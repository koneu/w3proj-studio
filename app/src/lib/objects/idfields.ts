// Which object data fields hold object ids, by their metadata type: the Object Editor's choosers (one code, a list of
// them), copying objects between maps and Change Object Id (which rewrites them) go by it.

/** Metadata types holding one object code, and the object kinds offered. */
export const OBJECT_CODE: Record<string, string[]> = {
  unitCode: ["w3u"], abilCode: ["w3a"], upgradeCode: ["w3q"], heroAbilityCode: ["w3a"],
};
/** Metadata types holding a comma list of object codes. */
export const OBJECT_LIST: Record<string, string[]> = {
  unitList: ["w3u"], abilityList: ["w3a"], heroAbilityList: ["w3a"], itemList: ["w3t"], upgradeList: ["w3q"],
  techList: ["w3u", "w3q", "w3t"], buffList: ["w3h"], abilitySkinList: ["w3a"], unitSkinList: ["w3u"], effectList: ["w3h"],
};

/** Whether a field of this metadata type holds object ids. */
export const typeHoldsIds = (type: string | undefined): boolean => type !== undefined && (type in OBJECT_CODE || type in OBJECT_LIST);
