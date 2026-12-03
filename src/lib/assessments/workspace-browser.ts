const legacyPrefix = "unitest_ws_v3_";
const draftPrefix = "unitest_drafts_v4_";

export function draftStorageKey(uid: string) {
  return `${draftPrefix}${uid}`;
}

function removeMatchingKeys(storage: Storage, prefix: string) {
  for (let index = storage.length - 1; index >= 0; index--) {
    const key = storage.key(index);
    if (key?.startsWith(prefix)) storage.removeItem(key);
  }
}

export function clearLegacyWorkspaceCache(storage: Storage) {
  removeMatchingKeys(storage, legacyPrefix);
}

export function clearSessionDrafts(storage: Storage) {
  removeMatchingKeys(storage, draftPrefix);
}

export const SIGN_OUT_CHANNEL = "unitest-session";
