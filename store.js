// GitHub-backed store for the feed planner.
// Events live in a private repository as one JSON file per month (log/YYYY-MM.json).
// Every write merges by event id (newest `updated` wins), so two phones logging at
// the same moment never overwrite each other: a stale write is refetched, merged and retried.

const API = 'https://api.github.com';

export class GitHubError extends Error {
  constructor(status, msg) { super(msg); this.status = status; }
}

const b64encode = str => {
  const bytes = new TextEncoder().encode(str);
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
};
const b64decode = b64 => {
  const bin = atob(b64.replace(/\s/g, ''));
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new TextDecoder().decode(bytes);
};

export class GitHub {
  constructor({ repo, token }) { this.repo = repo; this.token = token; }
  async req(path, { method = 'GET', body } = {}) {
    const headers = { Accept: 'application/vnd.github+json', Authorization: 'Bearer ' + this.token };
    if (body) headers['Content-Type'] = 'application/json';
    let res;
    try {
      res = await fetch(`${API}/repos/${this.repo}${path}`, { method, headers, body: body && JSON.stringify(body), cache: 'no-store' });
    } catch (e) { throw new GitHubError(0, 'offline'); }
    if (res.status === 404 && method === 'GET') return null;
    if (!res.ok) {
      let msg = res.statusText;
      try { msg = (await res.json()).message || msg; } catch (e) {}
      throw new GitHubError(res.status, msg);
    }
    return res.json();
  }
  repoInfo() { return this.req(''); }
  async list(dir) { return (await this.req(`/contents/${dir}`)) || []; }
  async getJSON(path) {
    const r = await this.req(`/contents/${path}`);
    if (!r) return null;
    return { sha: r.sha, data: JSON.parse(b64decode(r.content)) };
  }
  async putText(path, text, sha, message) {
    const r = await this.req(`/contents/${path}`, { method: 'PUT', body: { message, content: b64encode(text), ...(sha ? { sha } : {}) } });
    return r.content.sha;
  }
}

export const monthOf = at => at.slice(0, 7);

// One event per line keeps the git history readable.
export const serializeMonth = events => {
  const list = [...events].sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : a.id < b.id ? -1 : 1));
  return '{\n"events": [\n' + list.map(e => JSON.stringify(e)).join(',\n') + '\n]\n}\n';
};

const newer = (a, b) => (!a ? b : !b ? a : (b.updated || 0) > (a.updated || 0) ? b : a);

export function mergeEvents(base, incoming) {
  const m = new Map(base.map(e => [e.id, e]));
  for (const e of incoming) m.set(e.id, newer(m.get(e.id), e));
  return [...m.values()];
}

const KEY = 'fp-state-v1';

export class Sync {
  constructor(gh, { onChange, onStatus }) {
    this.gh = gh; this.onChange = onChange; this.onStatus = onStatus;
    const saved = JSON.parse(localStorage.getItem(KEY) || 'null');
    this.months = saved?.months || {};          // ym -> {sha, events:[]}
    this.settings = saved?.settings || null;     // {sha, data}
    this.pending = saved?.pending || {};         // "ym|id" -> event
    this.pendingSettings = saved?.pendingSettings || null;
    this.flushing = null; this.state = 'idle'; this.error = null;
  }
  save() {
    localStorage.setItem(KEY, JSON.stringify({ months: this.months, settings: this.settings, pending: this.pending, pendingSettings: this.pendingSettings }));
  }
  reset() { localStorage.removeItem(KEY); this.months = {}; this.settings = null; this.pending = {}; this.pendingSettings = null; }
  pendingCount() { return Object.keys(this.pending).length + (this.pendingSettings ? 1 : 0); }

  // All live events, pending writes included.
  events() {
    let all = [];
    for (const m of Object.values(this.months)) all = mergeEvents(all, m.events);
    all = mergeEvents(all, Object.values(this.pending));
    return all.filter(e => !e.deleted);
  }
  settingsData() { return { ...(this.settings?.data || {}), ...(this.pendingSettings || {}) }; }

  status(state, error = null) { this.state = state; this.error = error; this.onStatus?.(state, error); }

  put(ev, prevAt) {
    ev.updated = Date.now();
    this.pending[monthOf(ev.at) + '|' + ev.id] = ev;
    if (prevAt && monthOf(prevAt) !== monthOf(ev.at)) {
      this.pending[monthOf(prevAt) + '|' + ev.id] = { id: ev.id, at: prevAt, deleted: true, updated: ev.updated - 1, by: ev.by };
    }
    this.save(); this.onChange?.(); this.flush();
  }
  remove(ev) { this.put({ ...ev, deleted: true }); }
  setSettings(patch) {
    this.pendingSettings = { ...(this.pendingSettings || {}), ...patch };
    this.save(); this.onChange?.(); this.flush();
  }

  async pull() {
    if (this.flushing) await this.flushing;
    this.status('syncing');
    try {
      const files = (await this.gh.list('log')).filter(f => /^\d{4}-\d{2}\.json$/.test(f.name));
      let changed = false;
      for (const f of files) {
        const ym = f.name.slice(0, 7);
        if (this.months[ym]?.sha === f.sha) continue;
        const r = await this.gh.getJSON(f.path);
        if (r) { this.months[ym] = { sha: r.sha, events: r.data.events || [] }; changed = true; }
      }
      const s = await this.gh.getJSON('settings.json');
      if (s && s.sha !== this.settings?.sha) { this.settings = s; changed = true; }
      this.save();
      if (changed) this.onChange?.();
      this.status(this.pendingCount() ? 'pending' : 'ok');
      if (this.pendingCount()) await this.flush();
    } catch (e) { this.status(e.status === 0 ? 'offline' : 'error', e); }
  }

  flush() {
    if (this.flushing) return this.flushing;
    this.flushing = this._flush().finally(() => { this.flushing = null; });
    return this.flushing;
  }
  async _flush() {
    if (!this.pendingCount()) return;
    this.status('syncing');
    try {
      const byMonth = {};
      for (const [k, ev] of Object.entries(this.pending)) (byMonth[k.split('|')[0]] ??= []).push([k, ev]);
      for (const [ym, items] of Object.entries(byMonth)) {
        const path = `log/${ym}.json`;
        for (let attempt = 0; ; attempt++) {
          const cur = await this.gh.getJSON(path);
          const merged = mergeEvents(cur?.data.events || [], items.map(([, e]) => e));
          const msg = items.map(([, e]) => describe(e)).join('; ').slice(0, 200);
          try {
            const sha = await this.gh.putText(path, serializeMonth(merged), cur?.sha, msg);
            this.months[ym] = { sha, events: merged };
            for (const [k, e] of items) if (this.pending[k]?.updated === e.updated) delete this.pending[k];
            this.save();
            break;
          } catch (e) {
            if ((e.status === 409 || e.status === 422) && attempt < 4) { await new Promise(r => setTimeout(r, 400 + Math.random() * 800)); continue; }
            throw e;
          }
        }
      }
      if (this.pendingSettings) {
        for (let attempt = 0; ; attempt++) {
          const cur = await this.gh.getJSON('settings.json');
          const sent = this.pendingSettings;
          const data = { ...(cur?.data || {}), ...sent };
          try {
            const sha = await this.gh.putText('settings.json', JSON.stringify(data, null, 1) + '\n', cur?.sha, 'Update settings');
            this.settings = { sha, data };
            if (this.pendingSettings === sent) this.pendingSettings = null;
            this.save();
            break;
          } catch (e) {
            if ((e.status === 409 || e.status === 422) && attempt < 4) { await new Promise(r => setTimeout(r, 400 + Math.random() * 800)); continue; }
            throw e;
          }
        }
      }
      this.onChange?.();
      this.status(this.pendingCount() ? 'pending' : 'ok');
    } catch (e) { this.status(e.status === 0 ? 'offline' : 'error', e); }
  }
}

export function describe(e) {
  const who = e.by ? e.by + ': ' : '';
  if (e.deleted) return `${who}delete ${e.id}`;
  const when = e.at.replace('T', ' ');
  switch (e.type) {
    case 'feed': return `${who}feed ${e.ml} ml ${when}`;
    case 'sleep': return `${who}sleep ${when}${e.end ? ' to ' + e.end.slice(11) : ' (asleep)'}`;
    case 'diaper': return `${who}diaper ${e.kind} ${when}`;
    case 'weight': return `${who}weight ${e.g} g ${when.slice(0, 10)}`;
    default: return `${who}${e.type} ${when}`;
  }
}
