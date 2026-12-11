// Coordinates and saved positions are always expressed in game board units.
function leagueFormationBoard({ editor, initial, preset, occupied, teamIndex, canEdit, onChange, boardId = 'league-slot-hero-' + teamIndex, boardLabel = '第 ' + teamIndex + ' 队阵法站位', maxHeroes = Infinity, onLimit = () => {} }) {
  const ns = 'http://www.w3.org/2000/svg';
  const svgNode = (tag, attrs = {}) => {
    const element = document.createElementNS(ns, tag);
    for (const [key, value] of Object.entries(attrs)) element.setAttribute(key, String(value));
    return element;
  };
  const key = pos => pos.x + ',' + pos.y;
  const heroes = new Map(editor.heroes.map(hero => [hero.id, hero]));
  const root = document.createElement('div');
  root.className = 'league-lineup-editor';
  const svg = svgNode('svg', { class: 'league-board', role: 'group', 'aria-label': boardLabel });
  const tools = document.createElement('div');
  tools.className = 'league-board-tools';
  const label = document.createElement('label'), caption = document.createElement('span');
  const select = document.createElement('select'), move = document.createElement('button');
  move.type = 'button'; move.className = 'config-small-button';
  caption.id = boardId;
  select.setAttribute('aria-labelledby', caption.id);
  label.append(caption, select); tools.append(label, move); root.append(svg, tools);
  const empty = document.createElement('option');
  empty.value = ''; empty.textContent = '空位 · 撤下英雄'; select.append(empty);
  for (const hero of editor.heroes) {
    if (occupied.has(hero.id)) continue;
    const option = document.createElement('option');
    option.value = hero.id; option.textContent = hero.optionLabel ?? hero.name; select.append(option);
  }
  let seats = [], lineup = new Map(), selected = '', moving = false, cells = new Map();
  const chosen = () => seats.filter(pos => lineup.has(key(pos))).map(pos => ({ heroId: lineup.get(key(pos)), pos }));
  function swap(a, b) {
    const first = lineup.get(a), second = lineup.get(b);
    if (first) lineup.set(b, first); else lineup.delete(b);
    if (second) lineup.set(a, second); else lineup.delete(a);
  }
  function activate(id) {
    if (!canEdit()) return;
    if (moving && selected !== id) { swap(selected, id); onChange(); }
    moving = false; selected = id; paint();
  }
  function paint() {
    for (const [id, cell] of cells) {
      const hero = lineup.get(id);
      const name = heroes.get(hero)?.name || hero || '空位';
      cell.group.setAttribute('aria-label', '站位 ' + id + '，' + name);
      cell.group.setAttribute('aria-pressed', String(selected === id));
      cell.group.classList.toggle('occupied', Boolean(hero));
      cell.title.textContent = name + ' · ' + id;
      cell.text.textContent = name;
      if ([...name].length > 4) {
        cell.text.setAttribute('textLength', '65');
        cell.text.setAttribute('lengthAdjust', 'spacingAndGlyphs');
      } else cell.text.removeAttribute('textLength');
    }
    caption.textContent = moving ? '点目标位置完成移动或交换' : '站位 ' + selected + ' · 英雄';
    select.value = lineup.get(selected) || '';
    move.textContent = moving ? '取消移动' : '移动 / 换位';
    move.hidden = !lineup.has(selected);
  }
  select.onchange = () => {
    if (!canEdit() || !selected) return;
    const id = select.value;
    const previous = id && [...lineup].find(([, value]) => value === id)?.[0];
    if (previous && previous !== selected) swap(previous, selected);
    else if (id) {
      if (!lineup.has(selected) && lineup.size >= maxHeroes) { paint(); onLimit('已达到可出战英雄人数'); return; }
      lineup.set(selected, id);
    }
    else lineup.delete(selected);
    moving = false; paint(); onChange();
  };
  move.onclick = () => {
    if (!canEdit()) return;
    moving = !moving; paint();
    if (moving) cells.get(selected)?.group.focus();
  };
  function draw(saved, preserve = true) {
    seats = editor.presets.find(p => p.id === Number(preset.value))?.seats ?? [];
    const valid = new Set(seats.map(key));
    lineup = new Map(saved.filter(h => valid.has(key(h.pos))).map(h => [key(h.pos), h.heroId]));
    if (preserve) {
      const free = seats.filter(pos => !lineup.has(key(pos)));
      for (const h of saved.filter(h => !valid.has(key(h.pos)))) {
        if (free.length) lineup.set(key(free.shift()), h.heroId);
      }
    }
    selected = seats.length ? key(seats[0]) : '';
    moving = false; cells = new Map(); svg.replaceChildren();
    const bounds = editor.board;
    if (!bounds || !seats.length) { tools.hidden = true; return; }
    tools.hidden = false;
    const { minX, minY, maxX, maxY } = bounds;
    // The game alternates the available columns on odd and even rows.
    // Each x increment offsets a position by half a tile.
    const dx = 39, dy = 37, w = 74, h = 31, left = 12, top = 12;
    const width = left * 2 + (maxX - minX) * dx + w;
    const height = top * 2 + (maxY - minY) * dy + h;
    svg.setAttribute('viewBox', '0 0 ' + width + ' ' + height);
    for (let y = minY; y <= maxY; y++) for (let x = minX; x <= maxX; x++) {
      const id = key({ x, y });
      if (!valid.has(id) && (x + y) % 2 !== 0) continue;
      const px = left + (x - minX) * dx, py = top + (y - minY) * dy;
      const rect = svgNode('rect', { x: px, y: py, width: w, height: h, rx: 5 });
      if (!valid.has(id)) { rect.setAttribute('class', 'league-board-blank'); svg.append(rect); continue; }
      const group = svgNode('g', { role: 'button', tabindex: '0', class: 'league-seat', 'data-seat': id });
      const title = svgNode('title'), text = svgNode('text', { x: px + w / 2, y: py + h / 2, 'text-anchor': 'middle', 'dominant-baseline': 'central' });
      group.append(title, rect, text); svg.append(group); cells.set(id, { group, title, text });
      group.onclick = () => activate(id);
      group.onkeydown = event => {
        if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); activate(id); }
        if (event.key === 'Escape') { moving = false; paint(); }
      };
    }
    // Keep active hit targets above any background tiles.
    for (const cell of cells.values()) svg.append(cell.group);
    paint();
  }
  draw(initial, false);
  let lastPreset = preset.value;
  preset.onchange = () => {
    const heroes = chosen();
    const nextSeats = editor.presets.find(p => p.id === Number(preset.value))?.seats ?? [];
    if (Number.isFinite(maxHeroes) && nextSeats.length < heroes.length) {
      preset.value = lastPreset;
      onLimit('所选阵法的站位不足');
      return;
    }
    lastPreset = preset.value;
    draw(heroes);
    onChange();
  };
  return { root, chosen };
}
