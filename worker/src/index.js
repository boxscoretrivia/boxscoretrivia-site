// Box Score Daily: friends API (Cloudflare Worker + D1)
// Players pick a nickname (no email, no password). The site keeps a random secret on the
// device; only its SHA-256 hash is stored here. Groups are private: only members can see
// each other's results.

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET,POST,OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type',
  'Access-Control-Max-Age': '86400',
};
const json = (o, status = 200) => new Response(JSON.stringify(o), { status, headers: { ...CORS, 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } });
const fail = (error, status = 400) => json({ error }, status);

const SPORTS = ['nfl', 'mlb', 'nba', 'nhl', 'soccer', 'cfb', 'golf', 'mix'];
const DARTS = ['nfl', 'nba', 'mlb', 'golf'];
const GAME_RE = new RegExp('^(?:(?:' + SPORTS.join('|') + ')|darts-(?:' + DARTS.join('|') + ')|cross-(?:' + SPORTS.join('|') + '))$');
const LIMITS = { groupsOwned: 10, groupsJoined: 20, groupSize: 100 };

const CODE_ABC = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
function randStr(n, abc) {
  const b = crypto.getRandomValues(new Uint8Array(n));
  let s = '';
  for (const x of b) s += abc[x % abc.length];
  return s;
}
const randHex = (bytes) => [...crypto.getRandomValues(new Uint8Array(bytes))].map((x) => x.toString(16).padStart(2, '0')).join('');
async function sha256(s) {
  const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s));
  return [...new Uint8Array(d)].map((x) => x.toString(16).padStart(2, '0')).join('');
}

// New York date, the same day boundary the games use
function nyDay(offsetDays = 0) {
  const d = new Date(Date.now() + offsetDays * 864e5);
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);
}
function dayMinus(day, n) {
  const d = new Date(day + 'T12:00:00Z');
  d.setUTCDate(d.getUTCDate() - n);
  return d.toISOString().slice(0, 10);
}

// Nicknames: 2-16 characters, letters/numbers/spaces/_-.'; basic word filter
const BAD_PARTS = ['fuck', 'shit', 'bitch', 'cunt', 'nigg', 'fagg', 'whore', 'slut', 'rapist', 'nazi', 'hitler', 'kkk', 'retard', 'asshole', 'porn', 'pussy', 'cock', 'dickhead', 'bigdick'];
const BAD_WORDS = ['fag', 'ass', 'cum', 'sex', 'rape', 'penis', 'tits'];
function cleanName(raw, max = 16) {
  const s = String(raw ?? '').replace(/\s+/g, ' ').trim();
  if (s.length < 2 || s.length > max) return { error: `Use 2 to ${max} characters.` };
  if (!/^[\p{L}\p{N} _.'-]+$/u.test(s)) return { error: 'Use letters, numbers, spaces, - _ . or \' only.' };
  const flat = s.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[0@]/g, 'o').replace(/[1!|]/g, 'i').replace(/3/g, 'e').replace(/\$|5/g, 's');
  const letters = flat.replace(/[^a-z]/g, '');
  if (BAD_PARTS.some((w) => letters.includes(w))) return { error: 'Please pick a different name.' };
  if (flat.split(/[^a-z]+/).some((w) => BAD_WORDS.includes(w))) return { error: 'Please pick a different name.' };
  return { value: s };
}

async function auth(env, b) {
  const id = String(b.id ?? ''), secret = String(b.secret ?? '');
  if (!/^[a-f0-9]{16}$/.test(id) || !/^[a-f0-9]{48}$/.test(secret)) return null;
  const row = await env.DB.prepare('SELECT id, nickname, secret_hash FROM players WHERE id = ?').bind(id).first();
  if (!row || row.secret_hash !== (await sha256(secret))) return null;
  return row;
}

async function myGroups(env, pid) {
  const r = await env.DB.prepare(
    'SELECT g.code, g.name, g.owner = ?1 AS owner, (SELECT COUNT(*) FROM members m2 WHERE m2.code = g.code) AS size FROM members m JOIN groups g ON g.code = m.code WHERE m.player = ?1 ORDER BY m.joined'
  ).bind(pid).all();
  return r.results.map((g) => ({ code: g.code, name: g.name, owner: !!g.owner, size: g.size }));
}

const routes = {
  'GET /health': async () => json({ ok: true, day: nyDay() }),

  // Create a player with a nickname; returns the device secret once
  'POST /player': async (env, b) => {
    const n = cleanName(b.nickname);
    if (n.error) return fail(n.error);
    const id = randHex(8), secret = randHex(24);
    await env.DB.prepare('INSERT INTO players (id, secret_hash, nickname, created) VALUES (?, ?, ?, ?)').bind(id, await sha256(secret), n.value, Date.now()).run();
    return json({ id, secret, nickname: n.value });
  },

  'POST /me': async (env, b) => {
    const me = await auth(env, b);
    if (!me) return fail('Not signed in', 401);
    return json({ nickname: me.nickname, groups: await myGroups(env, me.id) });
  },

  'POST /rename': async (env, b) => {
    const me = await auth(env, b);
    if (!me) return fail('Not signed in', 401);
    const n = cleanName(b.nickname);
    if (n.error) return fail(n.error);
    await env.DB.prepare('UPDATE players SET nickname = ? WHERE id = ?').bind(n.value, me.id).run();
    return json({ nickname: n.value });
  },

  'POST /group/create': async (env, b) => {
    const me = await auth(env, b);
    if (!me) return fail('Not signed in', 401);
    const n = cleanName(b.name, 30);
    if (n.error) return fail('Group name: ' + n.error);
    const owned = await env.DB.prepare('SELECT COUNT(*) AS c FROM groups WHERE owner = ?').bind(me.id).first();
    if (owned.c >= LIMITS.groupsOwned) return fail(`You can create up to ${LIMITS.groupsOwned} groups.`);
    const joined = await env.DB.prepare('SELECT COUNT(*) AS c FROM members WHERE player = ?').bind(me.id).first();
    if (joined.c >= LIMITS.groupsJoined) return fail(`You can be in up to ${LIMITS.groupsJoined} groups.`);
    let code = '';
    for (let i = 0; i < 6 && !code; i++) {
      const c = randStr(6, CODE_ABC);
      if (!(await env.DB.prepare('SELECT 1 FROM groups WHERE code = ?').bind(c).first())) code = c;
    }
    if (!code) return fail('Try again', 500);
    const now = Date.now();
    await env.DB.batch([
      env.DB.prepare('INSERT INTO groups (code, name, owner, created) VALUES (?, ?, ?, ?)').bind(code, n.value, me.id, now),
      env.DB.prepare('INSERT INTO members (code, player, joined) VALUES (?, ?, ?)').bind(code, me.id, now),
    ]);
    return json({ code, name: n.value });
  },

  // Public, minimal: lets the join page show the group's name before joining
  'POST /group/peek': async (env, b) => {
    const code = String(b.code ?? '').toUpperCase();
    if (!/^[A-Z0-9]{6}$/.test(code)) return fail('That invite code doesn\u2019t look right.');
    const g = await env.DB.prepare('SELECT name, (SELECT COUNT(*) FROM members WHERE code = ?1) AS size FROM groups WHERE code = ?1').bind(code).first();
    if (!g) return fail('No group with that code.', 404);
    return json({ code, name: g.name, size: g.size });
  },

  'POST /group/join': async (env, b) => {
    const me = await auth(env, b);
    if (!me) return fail('Not signed in', 401);
    const code = String(b.code ?? '').toUpperCase();
    const g = await env.DB.prepare('SELECT name, (SELECT COUNT(*) FROM members WHERE code = ?1) AS size FROM groups WHERE code = ?1').bind(code).first();
    if (!g) return fail('No group with that code.', 404);
    const already = await env.DB.prepare('SELECT 1 FROM members WHERE code = ? AND player = ?').bind(code, me.id).first();
    if (!already) {
      if (g.size >= LIMITS.groupSize) return fail('That group is full.');
      const joined = await env.DB.prepare('SELECT COUNT(*) AS c FROM members WHERE player = ?').bind(me.id).first();
      if (joined.c >= LIMITS.groupsJoined) return fail(`You can be in up to ${LIMITS.groupsJoined} groups.`);
      await env.DB.prepare('INSERT INTO members (code, player, joined) VALUES (?, ?, ?)').bind(code, me.id, Date.now()).run();
    }
    return json({ code, name: g.name });
  },

  'POST /group/leave': async (env, b) => {
    const me = await auth(env, b);
    if (!me) return fail('Not signed in', 401);
    const code = String(b.code ?? '').toUpperCase();
    await env.DB.prepare('DELETE FROM members WHERE code = ? AND player = ?').bind(code, me.id).run();
    const left = await env.DB.prepare('SELECT COUNT(*) AS c FROM members WHERE code = ?').bind(code).first();
    if (!left.c) await env.DB.prepare('DELETE FROM groups WHERE code = ?').bind(code).run();
    return json({ ok: true });
  },

  // Members only: everyone's results for a day plus the last 7 days
  'POST /group/view': async (env, b) => {
    const me = await auth(env, b);
    if (!me) return fail('Not signed in', 401);
    const code = String(b.code ?? '').toUpperCase();
    const day = /^\d{4}-\d{2}-\d{2}$/.test(b.day ?? '') ? b.day : nyDay();
    const g = await env.DB.prepare('SELECT name FROM groups WHERE code = ?').bind(code).first();
    if (!g) return fail('No group with that code.', 404);
    if (!(await env.DB.prepare('SELECT 1 FROM members WHERE code = ? AND player = ?').bind(code, me.id).first())) return fail('Join this group to see it.', 403);
    const [members, today, week] = await env.DB.batch([
      env.DB.prepare('SELECT p.id, p.nickname FROM members m JOIN players p ON p.id = m.player WHERE m.code = ? ORDER BY m.joined').bind(code),
      env.DB.prepare('SELECT r.player, r.game, r.score, r.max, r.pct, r.secs, r.line FROM results r JOIN members m ON m.player = r.player AND m.code = ? WHERE r.day = ?').bind(code, day),
      env.DB.prepare('SELECT r.player, COUNT(*) AS played, ROUND(AVG(r.pct)) AS avg, SUM(r.pct) AS total, COUNT(DISTINCT r.day) AS days FROM results r JOIN members m ON m.player = r.player AND m.code = ? WHERE r.day BETWEEN ? AND ? GROUP BY r.player').bind(code, dayMinus(day, 6), day),
    ]);
    // Never send other players' ids: use a per-response index instead
    const idx = new Map(members.results.map((m, i) => [m.id, i]));
    return json({
      code, name: g.name, day,
      members: members.results.map((m) => ({ n: idx.get(m.id), nickname: m.nickname, me: m.id === me.id })),
      today: today.results.map((r) => ({ n: idx.get(r.player), game: r.game, score: r.score, max: r.max, pct: r.pct, secs: r.secs, line: r.line })),
      week: week.results.map((r) => ({ n: idx.get(r.player), played: r.played, avg: r.avg, total: r.total, days: r.days })),
    });
  },

  // One result per player, day and game; the first one counts
  'POST /result': async (env, b) => {
    const me = await auth(env, b);
    if (!me) return fail('Not signed in', 401);
    const day = String(b.day ?? ''), game = String(b.game ?? '');
    if (day !== nyDay() && day !== nyDay(-1)) return fail('That game day is closed.');
    if (!GAME_RE.test(game)) return fail('Unknown game.');
    const max = Math.trunc(Number(b.max)), score = Math.trunc(Number(b.score));
    if (!(max >= 1 && max <= 150) || !(score >= 0 && score <= max)) return fail('Bad score.');
    const secs = b.secs == null ? null : Math.max(0, Math.min(86400, Math.trunc(Number(b.secs)) || 0));
    const line = String(b.line ?? '').slice(0, 60);
    const pct = Math.round((score / max) * 100);
    await env.DB.prepare('INSERT OR IGNORE INTO results (player, day, game, score, max, pct, secs, line, created) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .bind(me.id, day, game, score, max, pct, secs, line, Date.now()).run();
    return json({ ok: true });
  },
};

export default {
  async fetch(request, env) {
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS });
    const url = new URL(request.url);
    const handler = routes[`${request.method} ${url.pathname}`];
    if (!handler) return fail('Not found', 404);
    let body = {};
    if (request.method === 'POST') {
      const text = await request.text();
      if (text.length > 4000) return fail('Too large', 413);
      try { body = text ? JSON.parse(text) : {}; } catch { return fail('Bad JSON'); }
      if (typeof body !== 'object' || body === null || Array.isArray(body)) return fail('Bad JSON');
    }
    try {
      return await handler(env, body, request);
    } catch (e) {
      console.error(e);
      return fail('Something went wrong', 500);
    }
  },
};
