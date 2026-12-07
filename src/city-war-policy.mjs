export const CITY_WAR_MARCH_TARGETS = Object.freeze([100, 50, 40, 30, 20, 10]);

export function cityWarFleetPreference(preferences, id) {
  return preferences?.fleetPreferences?.find(row => row.id === id) ?? {
    id, role: preferences?.defenceFleetIds?.includes(id) ? 'defence' : 'attack',
    autoRepair: true, repairSpeedUp: false, marchSpeedUp: false,
  };
}

export function cityWarAutoRepair(preferences, id) {
  return preferences.autoRepair && cityWarFleetPreference(preferences, id).autoRepair;
}
