import { api } from '../api.js';

// The Season tab's routes (backend/src/routes/season.js). Amounts are wei strings; a balance
// the server could not read is null. Mutating calls toast their own refusal (see api.js);
// `quiet` hands the notice to the caller.

const seg = encodeURIComponent;

// Wallets: { funders, seeds, planDefaults, planLimits, minHours, dryRun }.
export const wallets = () => api('/season/wallets');
export const generate = (count, role) => api('/season/wallets/generate', 'POST', { count, role });
export const importFunders = (privateKeys) => api('/season/wallets/import', 'POST', { privateKeys, role: 'funder' });
export const removeWallet = (id, opts) => api(`/season/wallets/${seg(id)}`, 'DELETE', undefined, opts);
/** Private keys, and the record that these wallets were backed up. */
export const backup = (body) => api('/season/wallets/backup', 'POST', { confirm: true, ...body });

export const markSuperMain = (ids) => api('/season/funders/super-main', 'POST', { ids });
export const clearSuperMain = (ids) => api('/season/funders/super-main/clear', 'POST', { ids });

// Hand-off: { count, minHours, wallets, graduated, withdrawn }.
export const seasoned = () => api('/season/seasoned');
export const withdraw = (ids) => api('/season/seasoned/withdraw', 'POST', { ids });
export const restore = (ids) => api('/season/seasoned/restore', 'POST', { ids });
/** to: 'launch' | 'transfer'. Answers { claimed, available, shortfall }. One-way. */
export const claim = (count, to) => api('/season/seasoned/claim', 'POST', { count, to });
export const handoffKeys = (ids) => api('/season/handoffs/keys', 'POST', { confirm: true, ids });

// Campaigns.
export const campaigns = () => api('/season/campaigns');
export const campaign = (id) => api(`/season/campaigns/${seg(id)}`);
/** Writes nothing. The seed it answers with is what start sends back. */
export const preview = (body, opts) => api('/season/campaigns/preview', 'POST', body, opts);
export const start = (body, opts) => api('/season/campaigns', 'POST', body, opts);
export const batch = (body) => api('/season/campaigns/batch', 'POST', body);
export const pause = (id) => api(`/season/campaigns/${seg(id)}/pause`, 'POST');
export const resume = (id) => api(`/season/campaigns/${seg(id)}/resume`, 'POST');
export const cancel = (id) => api(`/season/campaigns/${seg(id)}/cancel`, 'POST');

// Funder sweep. The job is read and stopped through the ordinary sweep routes (api.js).
export const sweepPreview = (destinationId, route) =>
  api(`/season/sweep/preview?destinationId=${seg(destinationId)}&route=${seg(route)}`);
export const sweep = (body, opts) => api('/season/sweep', 'POST', { ...body, confirm: true }, opts);
export const resumeSweep = (id, opts) => api(`/season/sweep/${seg(id)}/resume`, 'POST', undefined, opts);
