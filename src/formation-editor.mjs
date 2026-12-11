// Fleet and league editors use the same unlocked formations and coordinates.
export function formationEditorCatalog(config, player, unlockedIds) {
  const rows = name => config?.tables?.[name]?.data ?? [];
  const slots = rows('FormationTypePositionCfg').filter(row => Array.isArray(row.position) && row.position.length === 2
    && row.position.every(Number.isSafeInteger));
  const positions = slots.map(row => row.position);
  const board = positions.length ? {
    minX: Math.min(...positions.map(pos => pos[0])), maxX: Math.max(...positions.map(pos => pos[0])),
    minY: Math.min(...positions.map(pos => pos[1])), maxY: Math.max(...positions.map(pos => pos[1])),
  } : null;
  const names = new Map(rows('FormationTypeUnlockCfg').map(row => [row.id, row.name]));
  const presets = [...new Set([1, ...unlockedIds])].map(id => ({
    id, name: names.get(id) || (id === 1 ? '基础阵法' : '阵法 ' + id),
    seats: slots.filter(row => row.id === id).sort((a, b) => a.index - b.index)
      .map(row => ({ x: row.position[0], y: row.position[1] })),
  })).filter(preset => preset.seats.length);
  const maxHeroes = rows('FormationHeroNumCfg').reduce((max, row) =>
    player.mainlineStage > row.mainlineStage ? Math.max(max, row.heroNum) : max, 0);
  return { presets, maxHeroes, board };
}
