// The id of the job a panel was last watching, kept per browser so a reload can
// pick a running job back up. A convenience only: storage may be disabled.

export function loadId(key) {
  try {
    return localStorage.getItem(key) || null;
  } catch {
    return null;
  }
}

export function saveId(key, id) {
  try {
    if (id) localStorage.setItem(key, id);
    else localStorage.removeItem(key);
  } catch {
    // Not fatal: the job runs on the server either way.
  }
}
