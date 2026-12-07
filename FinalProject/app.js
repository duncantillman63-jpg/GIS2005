'use strict';

const ui = Object.fromEntries([
  'hole', 'hole-buttons', 'status', 'overview', 'hole-title', 'hole-intro',
  'distance', 'elevation', 'water', 'trees', 'previous', 'next', 'report', 'survey-status'
].map(id => [id, document.getElementById(id)]));

async function start() {
  await customElements.whenDefined('arcgis-map');
  const mapElement = document.getElementById('map');
  await mapElement.viewOnReady();
  const [Graphic, GraphicsLayer, Polyline, lengthOperator, intersectsOperator] = await $arcgis.import([
    '@arcgis/core/Graphic.js',
    '@arcgis/core/layers/GraphicsLayer.js',
    '@arcgis/core/geometry/Polyline.js',
    '@arcgis/core/geometry/operators/geodeticLengthOperator.js',
    '@arcgis/core/geometry/operators/intersectsOperator.js'
  ]);
  await lengthOperator.load();
  const map = mapElement.map;
  const view = mapElement.view;
  await map.loadAll();
  map.basemap = 'satellite';
  const layers = map.allLayers.toArray().filter(layer => layer.type === 'feature');
  const byServiceId = id => layers.find(layer => layer.url?.endsWith('/' + id) || layer.layerId === id);
  const teesLayer = byServiceId(1);
  const basketsLayer = byServiceId(0);
  const waterLayer = byServiceId(6);
  const treesLayer = byServiceId(5);
  const contoursLayer = byServiceId(4);
  if ([teesLayer, basketsLayer, waterLayer, treesLayer, contoursLayer].some(layer => !layer)) {
    throw new Error('The web map must include tees, baskets, water, trees, and contours.');
  }
  async function readFeatures(layer) {
    const result = await layer.queryFeatures({ where: '1=1', outFields: ['*'], returnGeometry: true, outSpatialReference: { wkid: 4326 } });
    if (result.exceededTransferLimit) throw new Error(`The ${layer.title} query exceeded the service limit.`);
    return result.features;
  }
  const [tees, baskets, water, trees] = await Promise.all([teesLayer, basketsLayer, waterLayer, treesLayer].map(readFeatures));
  function indexPoints(features, field) {
    const result = new Map();
    for (const feature of features) {
      const number = Number(feature.attributes[field]);
      if (!Number.isInteger(number) || result.has(number) || feature.geometry?.type !== 'point') {
        throw new Error(`Check the ${field} numbers and point geometries in ArcGIS Online.`);
      }
      result.set(number, feature);
    }
    return result;
  }
  const teeIndex = indexPoints(tees, 'Tee');
  const basketIndex = indexPoints(baskets, 'Basket');
  if (!teeIndex.size || teeIndex.size !== basketIndex.size || [...teeIndex.keys()].some(n => !basketIndex.has(n))) {
    throw new Error('Each tee needs a basket with the same hole number.');
  }
  const holes = [...teeIndex.keys()].sort((a,b) => a-b).map(number => {
    const tee = teeIndex.get(number), basket = basketIndex.get(number);
    const line = new Polyline({ spatialReference: { wkid: 4326 }, paths: [[[tee.geometry.x, tee.geometry.y], [basket.geometry.x, basket.geometry.y]]] });
    const teeZ = tee.attributes.RASTERVALU, basketZ = basket.attributes.RASTERVALU;
    return {
      number, tee, basket, line,
      feet: Math.round(lengthOperator.execute(line, { unit: 'feet' })),
      elevation: Number.isFinite(teeZ) && Number.isFinite(basketZ) ? Math.round((basketZ - teeZ) * 3.28084) : null,
      water: water.some(feature => intersectsOperator.execute(line, feature.geometry)),
      trees: trees.some(feature => intersectsOperator.execute(line, feature.geometry))
    };
  });

  function pointRenderer(style, color) {
    return { type: 'simple', symbol: { type: 'simple-marker', style, color, size: 16, outline: { color: 'white', width: 1.5 } } };
  }
  for (const [layer, field, title, style, color] of [
    [teesLayer, 'Tee', 'Tee', 'square', '#196849'],
    [basketsLayer, 'Basket', 'Basket', 'circle', '#ffcc42']
  ]) {
    layer.outFields = ['*'];
    layer.renderer = pointRenderer(style, color);
    layer.labelsVisible = true;
    layer.labelingInfo = [{ labelExpressionInfo: { expression: `$feature.${field}` }, symbol: { type: 'text', color: 'white', haloColor: '#28382f', haloSize: 1, font: { size: 11, weight: 'bold' } }, labelPlacement: 'above-center' }];
    layer.popupTemplate = { title: `${title} {${field}}`, content: [{ type: 'fields', fieldInfos: [{ fieldName: field, label: 'Hole number' }, { fieldName: 'RASTERVALU', label: 'Ground elevation (meters)', format: { places: 2 } }] }] };
  }
  waterLayer.renderer = { type: 'simple', symbol: { type: 'simple-fill', color: [60,160,215,0.3], outline: { color: '#278bb9', width: 1.5 } } };
  treesLayer.renderer = { type: 'simple', symbol: { type: 'simple-fill', color: [92,150,70,0.25], outline: { color: '#3b8045', width: 1.3 } } };
  waterLayer.popupTemplate = { title: 'Mapped water area', content: 'Water hazard mapped for this course guide.' };
  treesLayer.popupTemplate = { title: 'Mapped tree area', content: 'Tree area mapped for this course guide.' };
  contoursLayer.renderer = { type: 'simple', symbol: { type: 'simple-line', color: [243,201,141,0.8], width: 1 } };
  contoursLayer.popupTemplate = { title: 'Contour elevation', content: '{Contour} ft' };
  const lines = new GraphicsLayer({ title: 'Direct tee-to-basket lines' });
  const selection = new GraphicsLayer({ title: 'Selected hole', listMode: 'hide' });
  map.addMany([lines, selection]);
  for (const hole of holes) lines.add(new Graphic({ geometry: hole.line, attributes: { hole: hole.number }, symbol: { type: 'simple-line', color: '#ffda64', width: 1.5, style: 'dash' } }));
  const controls = document.getElementById('layer-controls');
  for (const [layer, title] of [[teesLayer,'Tees'],[basketsLayer,'Baskets'],[waterLayer,'Water'],[treesLayer,'Trees'],[contoursLayer,'Contours (5 ft)'],[lines,'Direct lines']]) {
    const label = document.createElement('label');
    const input = document.createElement('input');
    input.type = 'checkbox'; input.checked = layer.visible;
    input.addEventListener('change', () => { layer.visible = input.checked; });
    label.append(input, document.createTextNode(title)); controls.append(label);
  }
  let selected = null;
  function goTo(target, options) {
    view.goTo(target, options).catch(error => { if (error.name !== 'AbortError') console.error(error); });
  }
  function updateControls() {
    ui.hole.value = selected ? String(selected.number) : '';
    for (const button of ui['hole-buttons'].children) button.setAttribute('aria-pressed', String(Number(button.dataset.hole) === selected?.number));
    const index = selected ? holes.indexOf(selected) : -1;
    ui.previous.disabled = index <= 0;
    ui.next.disabled = index < 0 || index >= holes.length - 1;
    ui.report.disabled = !selected || !window.COURSE_CONFIG.surveyUrl;
    ui['survey-status'].textContent = selected ? `Enter Hole ${selected.number} in the survey.` : 'Select a hole to report an issue.';
  }
  function selectHole(number) {
    selected = holes.find(hole => hole.number === number);
    if (!selected) return;
    selection.removeAll();
    for (const [color,width] of [['#26342c',7],['#ffd447',4]]) selection.add(new Graphic({ geometry: selected.line, symbol: { type: 'simple-line', color, width } }));
    goTo({ target: selected.line.extent.expand(1.8) });
    ui['hole-title'].textContent = `Hole ${selected.number}`;
    ui['hole-intro'].textContent = 'Tee and basket loaded from your ArcGIS Online layers.';
    ui.distance.textContent = `${selected.feet} ft`;
    const change = selected.elevation;
    ui.elevation.textContent = change === null ? 'Elevation unavailable' : change === 0 ? 'Approximately level' : `About ${Math.abs(change)} ft ${change > 0 ? 'uphill' : 'downhill'}`;
    ui.water.textContent = selected.water ? 'Direct line intersects water' : 'No mapped intersection';
    ui.trees.textContent = selected.trees ? 'Direct line intersects tree area' : 'No mapped intersection';
    updateControls();
  }
  const courseExtent = holes.reduce((extent,hole) => extent ? extent.union(hole.line.extent) : hole.line.extent.clone(), null);
  function overview() {
    selected = null; selection.removeAll();
    view.closePopup(); goTo(courseExtent.expand(1.3));
    ui['hole-title'].textContent = 'Course overview';
    ui['hole-intro'].textContent = `${holes.length} mapped holes. Select a tee, basket, or hole button.`;
    for (const id of ['distance','elevation','water','trees']) ui[id].textContent = 'Select a hole';
    updateControls();
  }
  ui.hole.replaceChildren(new Option('Full course',''));
  for (const hole of holes) {
    ui.hole.add(new Option(`Hole ${hole.number}`,String(hole.number)));
    const button = document.createElement('button');
    button.textContent = hole.number; button.dataset.hole = hole.number;
    button.setAttribute('aria-label',`Select hole ${hole.number}`);
    button.addEventListener('click',() => selectHole(hole.number));
    ui['hole-buttons'].append(button);
  }
  view.on('click', async event => {
    try {
      const hit = await view.hitTest(event, { include: [teesLayer, basketsLayer, lines] });
      const graphic = hit.results.find(result => result.type === 'graphic')?.graphic;
      if (graphic) selectHole(Number(graphic.attributes.Tee ?? graphic.attributes.Basket ?? graphic.attributes.hole));
    } catch (error) { console.error(error); }
  });
  ui.hole.disabled = false; ui.overview.disabled = false;
  ui.hole.addEventListener('change',() => ui.hole.value ? selectHole(Number(ui.hole.value)) : overview());
  ui.overview.addEventListener('click',overview);
  ui.previous.addEventListener('click',() => selectHole(holes[holes.indexOf(selected)-1].number));
  ui.next.addEventListener('click',() => selectHole(holes[holes.indexOf(selected)+1].number));
  ui.report.addEventListener('click',() => {
    if (!selected) return;
    const config = window.COURSE_CONFIG;
    const url = new URL(config.surveyUrl);
    if (config.surveyHoleField) url.searchParams.set(`field:${config.surveyHoleField}`,String(selected.number));
    window.open(url.href,'_blank','noopener,noreferrer');
  });
  ui.status.textContent = `${holes.length} holes · ArcGIS Online web map · Hosted tees, baskets, hazards, and contours`;
  overview();
}
start().catch(error => {
  console.error(error);
  ui.status.textContent = `Map could not load. ${error.message} Check your internet connection and public sharing on the web map and layers.`;
  ui.status.style.color = '#9a291b';
});
