import crypto from 'node:crypto';
import { Buffer } from 'node:buffer';

const APP_VERSION = '3.1.22';
const COOKIE_NAME = 'reportform_workspace';
const COOKIE_MAX_AGE = 60 * 60 * 24 * 365 * 2;
const BASE_ASSESSMENT_NAMES = ['Week 4 Assessment', 'Week 8 Assessment', 'End of Term Test'];
const GRADE12_EXTRA_ASSESSMENTS = ['Pre-Mock Exam', 'Mock Exam', 'Post-Mock Exam'];
const ASSESSMENT_NAMES = [...BASE_ASSESSMENT_NAMES, ...GRADE12_EXTRA_ASSESSMENTS];

const nowIso = () => new Date().toISOString();
const makeId = p => `${p}_${Date.now().toString(36)}_${crypto.randomBytes(5).toString('hex')}`;
const normGrading = v => ['OBC', 'LEGACY'].includes(String(v || '').trim().toUpperCase()) ? 'OBC' : 'CBC';
const normSchoolType = v => ['DAY', 'BOARDING'].includes(String(v || '').trim().toUpperCase()) ? String(v).trim().toUpperCase() : '';
const normAssessment = v => ASSESSMENT_NAMES.includes(String(v || '').trim()) ? String(v).trim() : 'Week 4 Assessment';
const normGradeLevel = v => {
  const s = String(v || '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
  return ['FORM1', 'FORM2', 'GRADE10', 'GRADE11', 'GRADE12'].includes(s) ? s : 'OTHER';
};
const normStream = v => String(v || '').trim().toUpperCase().replace(/[^A-Z0-9-]/g, '').slice(0, 8);
function parseClassParts(v) {
  const r = String(v || '').trim();
  let m;
  if ((m = r.match(/^FORM\s*1\s*([A-Z0-9-]+)?$/i))) return { gradeLevel: 'FORM1', stream: normStream(m[1] || '') };
  if ((m = r.match(/^FORM\s*2\s*([A-Z0-9-]+)?$/i))) return { gradeLevel: 'FORM2', stream: normStream(m[1] || '') };
  if ((m = r.match(/^(?:GRADE\s*)?(10|11|12)\s*([A-Z0-9-]+)?$/i))) return { gradeLevel: `GRADE${m[1]}`, stream: normStream(m[2] || '') };
  return { gradeLevel: 'OTHER', stream: '' };
}
function classNameFromParts(gl, st, custom = '') {
  const g = normGradeLevel(gl), s = normStream(st);
  if (g === 'FORM1') return `Form 1${s}`.trim();
  if (g === 'FORM2') return `Form 2${s}`.trim();
  if (g === 'GRADE10') return `10${s}`.trim();
  if (g === 'GRADE11') return `11${s}`.trim();
  if (g === 'GRADE12') return `12${s}`.trim();
  return String(custom || '').trim();
}
const assessmentNamesForClass = (cn, gl = '') =>
  (normGradeLevel(gl) === 'GRADE12' || parseClassParts(cn).gradeLevel === 'GRADE12') ? ASSESSMENT_NAMES : BASE_ASSESSMENT_NAMES;

function cleanMark(value) {
  if (String(value || '').trim().toUpperCase() === 'ABSENT') return 'ABSENT';
  if (value === null || value === undefined || value === '') return null;
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0 || n > 100) throw new Error('Marks must be between 0 and 100');
  return Math.round(n * 10) / 10;
}

function emptyDb() {
  return { version: APP_VERSION, users: [], classes: [], assessments: [], subjects: [], pupils: [], marks: {} };
}

function migrateDb(input) {
  const d = input && typeof input === 'object' ? JSON.parse(JSON.stringify(input)) : emptyDb();
  d.version = APP_VERSION;
  for (const k of ['users', 'classes', 'assessments', 'subjects', 'pupils']) if (!Array.isArray(d[k])) d[k] = [];
  if (!d.marks || typeof d.marks !== 'object') d.marks = {};
  if (!d.users.length) {
    d.users.push({ id: makeId('usr'), name: '', phone: '', active: true, createdAt: nowIso() });
  }
  const user = d.users[0];
  let cls = d.classes.find(c => c.teacherId === user.id) || d.classes[0];
  if (!cls) {
    cls = { id: makeId('cls'), teacherId: user.id, teacherName: user.name || '', teacherPhone: user.phone || '', schoolName: '', schoolType: '', gradeLevel: 'OTHER', stream: '', name: '', term: 'Term 1', academicYear: new Date().getFullYear(), gradingSystem: 'CBC', active: true, createdAt: nowIso() };
    d.classes.push(cls);
  }
  let a = d.assessments.find(x => x.classId === cls.id && x.active) || d.assessments.find(x => x.classId === cls.id);
  if (!a) {
    a = { id: makeId('asmt'), classId: cls.id, name: 'Week 4 Assessment', schoolDateType: '', schoolDate: '', active: true, createdAt: nowIso() };
    d.assessments.push(a);
  }
  return d;
}

function ctx(db) {
  const standaloneUser = () => db.users[0] || (db.users.push({ id: makeId('usr'), name: '', phone: '', active: true, createdAt: nowIso() }), db.users[0]);
  const userClass = uid => db.classes.find(c => c.teacherId === uid) || db.classes[0] || null;
  const userAssessment = uid => {
    const c = userClass(uid);
    if (!c) return null;
    return db.assessments.find(a => a.classId === c.id && a.active) || db.assessments.find(a => a.classId === c.id) || null;
  };
  const classSubjects = cid => (db.subjects || []).filter(s => s.classId === cid && s.active !== false);
  const classPupils = cid => (db.pupils || []).filter(p => p.classId === cid && p.active !== false);
  const markKey = (aid, pid, sid) => `${aid}::${pid}::${sid}`;
  return { standaloneUser, userClass, userAssessment, classSubjects, classPupils, markKey };
}

function hasData(db) {
  return (db?.pupils?.length || 0) > 0 || (db?.subjects?.length || 0) > 0 || Object.keys(db?.marks || {}).length > 0;
}

function getCfg(env) {
  const url = String(env.SUPABASE_URL || '').trim().replace(/\/+$/, '');
  const key = String(env.SUPABASE_SERVICE_ROLE_KEY || '').trim();
  const ownerEmail = String(env.OWNER_EMAIL || '').trim().toLowerCase();
  const ownerPasscode = String(env.OWNER_PASSCODE || '');
  const tokenSecret = String(env.TOKEN_SECRET || crypto.createHash('sha256').update(key || ownerPasscode || 'edusend-local-dev').digest('hex'));
  return { url, key, ownerEmail, ownerPasscode, tokenSecret, sbOn: Boolean(url && key), ownerOn: Boolean(ownerEmail && ownerPasscode), openaiKey: String(env.OPENAI_API_KEY || '').trim() };
}

async function sbFetch(cfg, pathAndQuery, opts = {}) {
  if (!cfg.sbOn) throw new Error('Supabase is not configured');
  const res = await fetch(`${cfg.url}/rest/v1/${pathAndQuery}`, {
    ...opts,
    headers: {
      'apikey': cfg.key,
      'Authorization': `Bearer ${cfg.key}`,
      'Content-Type': 'application/json',
      ...(opts.headers || {})
    }
  });
  if (!res.ok) {
    const txt = await res.text().catch(() => '');
    throw new Error(`Supabase HTTP ${res.status}: ${txt.slice(0, 200)}`);
  }
  const ct = res.headers.get('content-type') || '';
  return ct.includes('application/json') ? res.json() : res.text();
}

function verifyPasscode(passcode, stored) {
  const parts = String(stored || '').split(':');
  if (parts.length !== 2) return false;
  const derived = crypto.scryptSync(String(passcode || ''), parts[0], 64);
  const expected = Buffer.from(parts[1], 'hex');
  return derived.length === expected.length && crypto.timingSafeEqual(derived, expected);
}
function hashPasscode(passcode) {
  const salt = crypto.randomBytes(16).toString('hex');
  return `${salt}:${crypto.scryptSync(String(passcode || ''), salt, 64).toString('hex')}`;
}
function signToken(cfg, payload) {
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const sig = crypto.createHmac('sha256', cfg.tokenSecret).update(body).digest('base64url');
  return `${body}.${sig}`;
}
function verifyToken(cfg, token) {
  const [body, sig] = String(token || '').split('.');
  if (!body || !sig) return null;
  const expected = crypto.createHmac('sha256', cfg.tokenSecret).update(body).digest('base64url');
  const a = Buffer.from(sig), b = Buffer.from(expected);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  try {
    const p = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
    if (p.exp && Date.now() > p.exp) return null;
    return p;
  } catch { return null; }
}

function computeSnapshot(workspaceKey, db) {
  const c = ctx(db), user = c.standaloneUser(), cls = c.userClass(user.id) || {}, asmt = c.userAssessment(user.id) || {};
  const subjects = c.classSubjects(cls.id), pupils = c.classPupils(cls.id);
  const norm = v => String(v || '').trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
  const snapshotKey = cls.name ? [workspaceKey, norm(cls.schoolName), norm(cls.name), norm(cls.term), String(cls.academicYear || ''), norm(asmt.name)].join('|') : workspaceKey;
  let completed = 0, totalMarks = 0, markCount = 0;
  for (const p of pupils) {
    let ok = subjects.length > 0;
    for (const s of subjects) {
      const m = db.marks?.[c.markKey(asmt.id, p.id, s.id)];
      if (m === null || m === undefined || m === '') ok = false;
      else if (m !== 'ABSENT' && Number.isFinite(Number(m))) { totalMarks += Number(m); markCount++; }
    }
    if (ok) completed++;
  }
  return {
    snapshot_key: snapshotKey,
    workspace_key: workspaceKey,
    school_name: String(cls.schoolName || ''),
    class_name: String(cls.name || ''),
    teacher_name: String(cls.teacherName || user.name || ''),
    teacher_phone: String(cls.teacherPhone || user.phone || ''),
    term: String(cls.term || ''),
    academic_year: String(cls.academicYear || ''),
    assessment_name: String(asmt.name || ''),
    pupil_count: pupils.length,
    subject_count: subjects.length,
    completed_count: completed,
    average_mark: markCount ? Math.round((totalMarks / markCount) * 10) / 10 : null,
    submitted_at: nowIso()
  };
}

async function getWorkspace(cfg, key) {
  if (!cfg.sbOn) return migrateDb(emptyDb());
  const rows = await sbFetch(cfg, `edusend_workspaces?workspace_key=eq.${encodeURIComponent(key)}&select=*`);
  const rec = Array.isArray(rows) ? rows[0] : null;
  return rec && rec.data ? migrateDb(rec.data) : migrateDb(emptyDb());
}
async function saveWorkspace(cfg, key, db) {
  if (!cfg.sbOn || !key || !hasData(db)) return false;
  const snap = computeSnapshot(key, db);
  const rows = [{ workspace_key: key, school_name: snap.school_name, class_name: snap.class_name, teacher_name: snap.teacher_name, term: snap.term, academic_year: snap.academic_year, assessment_name: snap.assessment_name, data: db, updated_at: snap.submitted_at }];
  if (snap.snapshot_key && snap.snapshot_key !== key) {
    rows.push({ workspace_key: snap.snapshot_key, school_name: snap.school_name, class_name: snap.class_name, teacher_name: snap.teacher_name, term: snap.term, academic_year: snap.academic_year, assessment_name: snap.assessment_name, data: db, updated_at: snap.submitted_at });
  }
  await sbFetch(cfg, 'edusend_workspaces?on_conflict=workspace_key', { method: 'POST', headers: { 'Prefer': 'resolution=merge-duplicates,return=minimal' }, body: JSON.stringify(rows) });
  await sbFetch(cfg, 'edusend_class_snapshots?on_conflict=snapshot_key', { method: 'POST', headers: { 'Prefer': 'resolution=merge-duplicates,return=minimal' }, body: JSON.stringify([snap]) });
  return true;
}

function stateForUser(cfg, db, user, workspaceKey) {
  const c = ctx(db), cls = c.userClass(user.id), assessment = c.userAssessment(user.id);
  const subjects = cls ? c.classSubjects(cls.id) : [], sourcePupils = cls ? c.classPupils(cls.id) : [];
  const pupils = sourcePupils.map(p => ({ ...p, classTeacherComment: assessment ? String(p.comments?.[assessment.id] || '') : '' }));
  const marks = {}, trash = { subjects: [], pupils: [] };
  if (cls) {
    trash.subjects = (db.subjects || []).filter(s => s.classId === cls.id && s.active === false).map(s => ({ id: s.id, name: s.name, removedAt: s.removedAt || '' }));
    trash.pupils = (db.pupils || []).filter(p => p.classId === cls.id && p.active === false).map(p => ({ id: p.id, name: p.name, firstName: p.firstName, surname: p.surname, sex: p.sex, removedAt: p.removedAt || '' }));
  }
  if (assessment) {
    for (const p of sourcePupils) {
      marks[p.id] = {};
      for (const s of subjects) marks[p.id][s.id] = db.marks[c.markKey(assessment.id, p.id, s.id)] ?? null;
    }
  }
  return {
    version: APP_VERSION,
    user: { id: user.id, name: user.name || '', phone: user.phone || '' },
    class: cls, assessment,
    assessmentOptions: cls ? assessmentNamesForClass(cls.name, cls.gradeLevel) : BASE_ASSESSMENT_NAMES,
    subjects, pupils, marks, trash,
    recovery: { serverSnapshots: [] },
    ai: { onlineConfigured: Boolean(cfg.openaiKey) },
    storage: { mode: 'cloudflare-supabase', multiTeacherReady: true, durableCloud: cfg.sbOn, workspace: String(workspaceKey).slice(-8) }
  };
}

function jsonResp(status, body, extraHeaders = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...extraHeaders }
  });
}

function parseCookies(header) {
  const out = {};
  for (const part of String(header || '').split(';')) {
    const idx = part.indexOf('=');
    if (idx > 0) out[part.slice(0, idx).trim()] = decodeURIComponent(part.slice(idx + 1).trim());
  }
  return out;
}

function requireAdmin(cfg, request) {
  const auth = String(request.headers.get('authorization') || '');
  const tok = auth.startsWith('Bearer ') ? auth.slice(7).trim() : '';
  const payload = verifyToken(cfg, tok);
  if (!payload || payload.purpose !== 'admin') throw Object.assign(new Error('Admin sign-in required'), { status: 401 });
  return payload;
}

const DEVICE_PREFIX = '__device__|';

function cleanDeviceId(id) {
  return String(id || '').replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 64);
}

function describeDevice(ua) {
  const s = String(ua || '');
  let os = 'Device';
  if (/iPhone/i.test(s)) os = 'iPhone';
  else if (/iPad/i.test(s)) os = 'iPad';
  else if (/Android/i.test(s)) {
    const m = s.match(/Android\s+([0-9.]+)(?:;\s*([^;\)]+))?/i);
    const model = m && m[2] ? m[2].replace(/\s*Build\/.*$/i, '').trim() : '';
    os = model ? `${model} (Android ${m[1]})` : (m ? `Android ${m[1]}` : 'Android');
  } else if (/Windows/i.test(s)) os = 'Windows PC';
  else if (/Mac OS X/i.test(s)) os = 'Mac';
  let browser = 'Browser';
  if (/Edg\//i.test(s)) browser = 'Edge';
  else if (/SamsungBrowser\//i.test(s)) browser = 'Samsung Internet';
  else if (/OPR\/|Opera/i.test(s)) browser = 'Opera';
  else if (/Phoenix/i.test(s)) browser = 'Phoenix';
  else if (/Firefox|FxiOS/i.test(s)) browser = 'Firefox';
  else if (/Chrome|CriOS/i.test(s)) browser = 'Chrome';
  else if (/Safari/i.test(s)) browser = 'Safari';
  return `${os} • ${browser}`;
}

async function recordDeviceEvent(cfg, payload = {}, errorEntry = null) {
  if (!cfg.sbOn) return false;
  const deviceId = cleanDeviceId(payload.deviceId);
  if (!deviceId) return false;
  const key = DEVICE_PREFIX + deviceId;
  const now = new Date().toISOString();
  let existingData = {};
  try {
    const rows = await sbFetch(cfg, `edusend_workspaces?workspace_key=eq.${encodeURIComponent(key)}&select=data`);
    const prev = Array.isArray(rows) ? rows[0] : null;
    if (prev && prev.data && typeof prev.data === 'object') existingData = prev.data;
  } catch (e) {}

  const ua = String(payload.userAgent || existingData.userAgent || '').slice(0, 300);
  const errors = Array.isArray(existingData.errors) ? existingData.errors.slice(0, 9) : [];
  let lastError = existingData.lastError || null;
  if (errorEntry && (errorEntry.reason || errorEntry.target)) {
    const entry = {
      at: now,
      kind: String(errorEntry.kind || 'error').slice(0, 40),
      target: String(errorEntry.target || '').slice(0, 220),
      status: errorEntry.status != null ? Number(errorEntry.status) : null,
      reason: String(errorEntry.reason || 'Unknown error').slice(0, 300),
      ms: errorEntry.ms != null ? Number(errorEntry.ms) : null,
      host: String(payload.host || '').slice(0, 120),
      version: String(payload.version || '').slice(0, 24)
    };
    errors.unshift(entry);
    lastError = entry;
  }

  const host = String(payload.host || existingData.host || '').slice(0, 120);
  const version = String(payload.version || existingData.version || '').slice(0, 24);
  const teacherName = String(payload.teacherName || existingData.teacherName || '').slice(0, 120);
  const className = String(payload.className || existingData.className || '').slice(0, 120);
  const data = {
    deviceId,
    deviceLabel: describeDevice(ua),
    userAgent: ua,
    version,
    host,
    online: payload.online !== undefined ? Boolean(payload.online) : existingData.online,
    net: String(payload.net || existingData.net || '').slice(0, 80),
    screen: String(payload.screen || existingData.screen || '').slice(0, 40),
    language: String(payload.language || existingData.language || '').slice(0, 30),
    teacherName,
    className,
    workspaceKey: String(payload.workspaceKey || existingData.workspaceKey || '').slice(0, 80),
    firstSeen: existingData.firstSeen || now,
    lastSeen: now,
    lastError,
    errors: errors.slice(0, 10)
  };

  await sbFetch(cfg, 'edusend_workspaces?on_conflict=workspace_key', {
    method: 'POST',
    headers: { Prefer: 'resolution=merge-duplicates,return=minimal' },
    body: JSON.stringify([{
      workspace_key: key,
      school_name: host,
      class_name: className,
      teacher_name: teacherName,
      term: version,
      academic_year: '',
      assessment_name: lastError ? 'ERROR' : 'OK',
      data,
      updated_at: now
    }])
  });
  return true;
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const pathname = url.pathname;
    const cfg = getCfg(env);

    try {
      if (pathname === '/restore' && request.method === 'GET') {
        const tok = String(url.searchParams.get('token') || '').trim();
        const payload = verifyToken(cfg, tok);
        if (!payload || payload.purpose !== 'restore_workspace' || !/^[a-f0-9]{48}$/.test(String(payload.workspaceKey || ''))) {
          return new Response('<!doctype html><html><body style="font-family:system-ui;padding:32px;text-align:center"><h2>Restore link expired or invalid</h2><p>Ask your EduSend Admin to send a fresh Restore link.</p><p><a href="/">Open EduSend</a></p></body></html>', { status: 400, headers: { 'Content-Type': 'text/html; charset=utf-8' } });
        }
        return new Response(null, {
          status: 302,
          headers: {
            'Location': '/?restored=1',
            'Cache-Control': 'no-store',
            'Set-Cookie': `${COOKIE_NAME}=${payload.workspaceKey}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${COOKIE_MAX_AGE}; Secure`
          }
        });
      }

      if (pathname === '/admin' || pathname === '/admin/') {
        return env.ASSETS.fetch(new Request(new URL('/admin.html', url.origin), request));
      }

      if (!pathname.startsWith('/api/')) {
        return env.ASSETS.fetch(request);
      }

      if (request.method === 'GET' && pathname === '/api/version') return jsonResp(200, { version: APP_VERSION, storage: 'cloudflare-supabase' });
      if (request.method === 'GET' && pathname === '/api/health') return jsonResp(200, { ok: true, version: APP_VERSION, storage: 'cloudflare-supabase', supabase: cfg.sbOn });
      if (request.method === 'GET' && pathname === '/api/activation/status') return jsonResp(200, { activated: true, version: APP_VERSION });
      if (request.method === 'POST' && pathname === '/api/activate') return jsonResp(200, { activated: true, version: APP_VERSION, message: 'Activation codes are disabled in this paid release.' });
      if (request.method === 'POST' && pathname === '/api/client-error') {
        const raw = await request.text().catch(() => '');
        console.error('[CLIENT-LOAD-FAIL]', raw.slice(0, 2000));
        return new Response(null, { status: 204, headers: { 'Cache-Control': 'no-store' } });
      }

      if (pathname.startsWith('/api/admin/')) {
        if (request.method === 'POST' && pathname === '/api/admin/login') {
          const b = await request.json().catch(() => ({}));
          const e = String(b.email || '').trim().toLowerCase(), p = String(b.passcode || '');
          let admin = null;
          if (cfg.ownerOn && e === cfg.ownerEmail) {
            const a = Buffer.from(p), bb = Buffer.from(cfg.ownerPasscode);
            if (a.length === bb.length && crypto.timingSafeEqual(a, bb)) admin = { email: cfg.ownerEmail, displayName: 'Owner', role: 'owner', canEdit: true };
          } else if (cfg.sbOn) {
            const rows = await sbFetch(cfg, `edusend_guidance_users?email=eq.${encodeURIComponent(e)}&select=id,email,display_name,passcode_hash,can_edit,active`);
            const row = Array.isArray(rows) ? rows[0] : null;
            if (row && row.active && verifyPasscode(p, row.passcode_hash)) admin = { id: row.id, email: row.email, displayName: row.display_name, role: 'guidance', canEdit: Boolean(row.can_edit) };
          }
          if (!admin) return jsonResp(401, { error: 'Invalid email or passcode' });
          const token = signToken(cfg, { ...admin, purpose: 'admin', exp: Date.now() + 1000 * 60 * 60 * 24 * 7 });
          return jsonResp(200, { token, user: admin, admin });
        }
        const admin = requireAdmin(cfg, request);
        if (request.method === 'GET' && pathname === '/api/admin/me') return jsonResp(200, { user: admin, admin });
        if (request.method === 'GET' && pathname === '/api/admin/overview') {
          const raw = cfg.sbOn ? await sbFetch(cfg, 'edusend_class_snapshots?select=*&order=submitted_at.desc') : [];
          const snapshots = (Array.isArray(raw) ? raw : []).map(r => ({
            ...r,
            total_pupils: Number(r.total_pupils ?? r.pupil_count ?? 0),
            completed_count: Number(r.completed_count ?? 0),
            proceed_count: Number(r.proceed_count ?? 0),
            repeat_count: Number(r.repeat_count ?? 0)
          }));
          const totals = {
            totalClasses: snapshots.length,
            totalPupils: snapshots.reduce((a, r) => a + r.total_pupils, 0),
            totalProceed: snapshots.reduce((a, r) => a + r.proceed_count, 0),
            totalRepeat: snapshots.reduce((a, r) => a + r.repeat_count, 0)
          };
          return jsonResp(200, { snapshots, totals, supabaseEnabled: cfg.sbOn, user: admin, admin });
        }
        if (request.method === 'GET' && pathname === '/api/admin/devices') {
          if (admin.role !== 'owner') return jsonResp(403, { error: 'Owner access required' });
          const rows = cfg.sbOn ? await sbFetch(cfg, 'edusend_workspaces?workspace_key=like.__device__|*&select=workspace_key,school_name,class_name,teacher_name,term,assessment_name,data,updated_at&order=updated_at.desc') : [];
          const devices = (Array.isArray(rows) ? rows : []).map(r => {
            const d = (r && r.data && typeof r.data === 'object') ? r.data : {};
            const errors = Array.isArray(d.errors) ? d.errors : [];
            return {
              deviceId: d.deviceId || String(r.workspace_key || '').replace(DEVICE_PREFIX, ''),
              deviceLabel: d.deviceLabel || describeDevice(d.userAgent || ''),
              userAgent: d.userAgent || '',
              version: d.version || r.term || '',
              host: d.host || r.school_name || '',
              online: d.online !== false,
              net: d.net || '',
              screen: d.screen || '',
              language: d.language || '',
              teacherName: d.teacherName || r.teacher_name || '',
              className: d.className || r.class_name || '',
              firstSeen: d.firstSeen || r.updated_at || '',
              lastSeen: d.lastSeen || r.updated_at || '',
              lastError: d.lastError || errors[0] || null,
              errors,
              errorCount: errors.length
            };
          });
          const dayAgo = Date.now() - 24 * 60 * 60 * 1000;
          const active24h = devices.filter(d => { const t = Date.parse(d.lastSeen || ''); return !isNaN(t) && t >= dayAgo; }).length;
          const failingCount = devices.filter(d => d.errorCount > 0 || d.lastError).length;
          return jsonResp(200, { supabaseEnabled: cfg.sbOn, totalDevices: devices.length, active24h, failingCount, devices });
        }
        if (request.method === 'GET' && pathname === '/api/admin/workspace') {
          const wk = String(url.searchParams.get('workspaceKey') || url.searchParams.get('key') || '').trim();
          const sk = String(url.searchParams.get('snapshotKey') || '').trim();
          if (!wk && !sk) return jsonResp(400, { error: 'Missing workspaceKey' });
          let rec = null, usedFallback = false, lookupKey = sk || wk;
          if (sk) {
            const rows = await sbFetch(cfg, `edusend_workspaces?workspace_key=eq.${encodeURIComponent(sk)}&select=*`);
            rec = Array.isArray(rows) ? rows[0] : null;
          }
          if ((!rec || !rec.data) && wk && wk !== sk) {
            const rows = await sbFetch(cfg, `edusend_workspaces?workspace_key=eq.${encodeURIComponent(wk)}&select=*`);
            rec = Array.isArray(rows) ? rows[0] : null;
            if (rec && rec.data) { usedFallback = Boolean(sk); lookupKey = wk; }
          }
          if (!rec || !rec.data) return jsonResp(404, { error: 'Workspace not found in Supabase' });
          return jsonResp(200, {
            workspace_key: lookupKey,
            device_workspace_key: wk || lookupKey,
            snapshot_key: sk || lookupKey,
            workspaceKey: wk || lookupKey,
            snapshotKey: sk || lookupKey,
            usedFallback,
            data: rec.data
          });
        }
        if (request.method === 'PUT' && pathname === '/api/admin/workspace/marks') {
          if (!admin.canEdit && admin.role !== 'owner') return jsonResp(403, { error: 'Forbidden' });
          const b = await request.json().catch(() => ({}));
          const wk = String(b.workspaceKey || '').trim();
          if (!wk) return jsonResp(400, { error: 'Missing workspaceKey' });
          const db = await getWorkspace(cfg, wk);
          const asmtId = String(b.assessmentId || (ctx(db).userAssessment(ctx(db).standaloneUser().id)?.id || '')).trim();
          for (const r of (Array.isArray(b.rows) ? b.rows : [])) {
            if (!r.pupilId || !r.subjectId || !asmtId) continue;
            db.marks[`${asmtId}:${r.pupilId}:${r.subjectId}`] = cleanMark(r.mark);
          }
          await saveWorkspace(cfg, wk, db);
          return jsonResp(200, { saved: true });
        }
        if (request.method === 'PUT' && pathname === '/api/admin/workspace/comment') {
          if (!admin.canEdit && admin.role !== 'owner') return jsonResp(403, { error: 'Forbidden' });
          const b = await request.json().catch(() => ({}));
          const wk = String(b.workspaceKey || '').trim();
          if (!wk || !b.pupilId) return jsonResp(400, { error: 'Missing workspaceKey or pupilId' });
          const db = await getWorkspace(cfg, wk);
          const asmtId = String(b.assessmentId || (ctx(db).userAssessment(ctx(db).standaloneUser().id)?.id || '')).trim();
          const p = (db.pupils || []).find(x => x.id === b.pupilId);
          if (p && asmtId) { p.comments = p.comments || {}; p.comments[asmtId] = String(b.comment || ''); }
          await saveWorkspace(cfg, wk, db);
          return jsonResp(200, { saved: true });
        }
        if (request.method === 'POST' && pathname === '/api/admin/restore-link') {
          if (!admin.canEdit && admin.role !== 'owner') return jsonResp(403, { error: 'Forbidden' });
          const b = await request.json().catch(() => ({}));
          const wk = String(b.workspaceKey || '').trim();
          if (!/^[a-f0-9]{48}$/.test(wk)) return jsonResp(400, { error: 'Invalid workspaceKey' });
          const token = signToken(cfg, { purpose: 'restore_workspace', workspaceKey: wk, exp: Date.now() + 1000 * 60 * 60 * 24 * 30 });
          return jsonResp(200, { url: `${url.origin}/restore?token=${encodeURIComponent(token)}` });
        }
        if (request.method === 'GET' && pathname === '/api/admin/guidance-users') {
          if (admin.role !== 'owner') return jsonResp(403, { error: 'Owner only' });
          const users = await sbFetch(cfg, 'edusend_guidance_users?select=id,email,display_name,can_edit,active,created_at&order=created_at.desc');
          return jsonResp(200, { users });
        }
        if (request.method === 'POST' && pathname === '/api/admin/guidance-users') {
          if (admin.role !== 'owner') return jsonResp(403, { error: 'Owner only' });
          const b = await request.json().catch(() => ({}));
          const e = String(b.email || '').trim().toLowerCase(), name = String(b.displayName || '').trim() || e;
          const existing = await sbFetch(cfg, `edusend_guidance_users?email=eq.${encodeURIComponent(e)}&select=id,passcode_hash`);
          const row = Array.isArray(existing) ? existing[0] : null;
          if (!row && !String(b.passcode || '').trim()) return jsonResp(400, { error: 'Enter a passcode for the new Guidance member.' });
          const body = { email: e, display_name: name, can_edit: Boolean(b.canEdit), active: b.active !== false, passcode_hash: String(b.passcode || '').trim() ? hashPasscode(String(b.passcode).trim()) : row.passcode_hash };
          const res = await sbFetch(cfg, 'edusend_guidance_users?on_conflict=email', { method: 'POST', headers: { 'Prefer': 'resolution=merge-duplicates,return=representation' }, body: JSON.stringify([body]) });
          return jsonResp(200, { user: Array.isArray(res) ? res[0] : res });
        }
        const gDel = pathname.match(/^\/api\/admin\/guidance-users\/([^/]+)$/);
        if (gDel && request.method === 'DELETE') {
          if (admin.role !== 'owner') return jsonResp(403, { error: 'Owner only' });
          await sbFetch(cfg, `edusend_guidance_users?id=eq.${encodeURIComponent(decodeURIComponent(gDel[1]))}`, { method: 'DELETE' });
          return jsonResp(200, { deleted: true });
        }
        if (request.method === 'DELETE' && pathname === '/api/admin/snapshot') {
          if (admin.role !== 'owner') return jsonResp(403, { error: 'Owner only' });
          const sk = String(url.searchParams.get('snapshotKey') || '').trim();
          await sbFetch(cfg, `edusend_class_snapshots?snapshot_key=eq.${encodeURIComponent(sk)}`, { method: 'DELETE' });
          if (sk.includes('|')) await sbFetch(cfg, `edusend_workspaces?workspace_key=eq.${encodeURIComponent(sk)}`, { method: 'DELETE' });
          return jsonResp(200, { deleted: true });
        }
        return jsonResp(404, { error: 'Admin endpoint not found' });
      }

      const cookies = parseCookies(request.headers.get('cookie'));
      let workspaceKey = cookies[COOKIE_NAME];
      let extraHeaders = {};
      if (!workspaceKey || !/^[a-f0-9]{48}$/.test(workspaceKey)) {
        workspaceKey = crypto.randomBytes(24).toString('hex');
        extraHeaders['Set-Cookie'] = `${COOKIE_NAME}=${workspaceKey}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${COOKIE_MAX_AGE}; Secure`;
      }

      let db = await getWorkspace(cfg, workspaceKey);
      const c = ctx(db), user = c.standaloneUser();

      if (request.method === 'GET' && (pathname === '/api/me' || pathname === '/api/class-data')) {
        return jsonResp(200, stateForUser(cfg, db, user, workspaceKey), extraHeaders);
      }
      if (request.method === 'GET' && pathname === '/api/backup') {
        return jsonResp(200, { appVersion: APP_VERSION, exportedAt: nowIso(), data: db }, extraHeaders);
      }
      if (request.method === 'POST' && pathname === '/api/device-ping') {
        const b = await request.json().catch(() => ({}));
        const cls = c.userClass(user.id);
        const stored = await recordDeviceEvent(cfg, {
          deviceId: b.deviceId, version: b.version || APP_VERSION,
          host: request.headers.get('host') || url.host,
          userAgent: b.userAgent || request.headers.get('user-agent') || '',
          online: b.online, net: b.net, screen: b.screen, language: b.language,
          teacherName: b.teacherName || cls?.teacherName || user?.name || '',
          className: b.className || cls?.name || '', workspaceKey
        }, null).catch(() => false);
        return jsonResp(200, { ok: true, stored }, extraHeaders);
      }
      if (request.method === 'POST' && pathname === '/api/client-error') {
        const b = await request.json().catch(() => ({}));
        const cls = c.userClass(user.id);
        const stored = await recordDeviceEvent(cfg, {
          deviceId: b.deviceId, version: b.version || APP_VERSION,
          host: request.headers.get('host') || url.host,
          userAgent: b.userAgent || request.headers.get('user-agent') || '',
          online: b.online, net: b.net, screen: b.screen, language: b.language,
          teacherName: b.teacherName || cls?.teacherName || user?.name || '',
          className: b.className || cls?.name || '', workspaceKey
        }, { kind: b.kind, target: b.target, status: b.status, reason: b.reason, ms: b.ms }).catch(() => false);
        return jsonResp(200, { ok: true, stored }, extraHeaders);
      }
      if (request.method === 'POST' && pathname === '/api/sync-snapshot') {
        const synced = await saveWorkspace(cfg, workspaceKey, db);
        return jsonResp(200, { synced }, extraHeaders);
      }
      if (request.method === 'POST' && pathname === '/api/restore') {
        const b = await request.json().catch(() => ({}));
        db = migrateDb(b?.data || b);
        await saveWorkspace(cfg, workspaceKey, db);
        return jsonResp(200, { restored: true, state: stateForUser(cfg, db, ctx(db).standaloneUser(), workspaceKey) }, extraHeaders);
      }
      if (request.method === 'PUT' && pathname === '/api/setup') {
        const b = await request.json().catch(() => ({}));
        const cls = c.userClass(user.id), asmt = c.userAssessment(user.id);
        user.name = String(b.teacherName ?? user.name ?? '').trim();
        user.phone = String(b.teacherPhone ?? user.phone ?? '').trim();
        if (cls) {
          cls.teacherName = user.name; cls.teacherPhone = user.phone;
          cls.schoolName = String(b.schoolName ?? cls.schoolName ?? '').trim();
          cls.schoolType = normSchoolType(b.schoolType ?? cls.schoolType);
          cls.gradeLevel = normGradeLevel(b.gradeLevel ?? cls.gradeLevel);
          cls.stream = normStream(b.stream ?? cls.stream);
          cls.name = classNameFromParts(cls.gradeLevel, cls.stream, b.className ?? cls.name);
          cls.term = String(b.term ?? cls.term ?? 'Term 1').trim();
          cls.academicYear = Number(b.academicYear || cls.academicYear || new Date().getFullYear());
          cls.gradingSystem = normGrading(b.gradingSystem ?? cls.gradingSystem);
        }
        if (asmt) {
          if (b.assessmentName !== undefined) asmt.name = normAssessment(b.assessmentName);
          if (b.schoolDateType !== undefined) asmt.schoolDateType = String(b.schoolDateType || '').toUpperCase();
          if (b.schoolDate !== undefined) asmt.schoolDate = String(b.schoolDate || '').trim();
        }
        await saveWorkspace(cfg, workspaceKey, db);
        return jsonResp(200, stateForUser(cfg, db, user, workspaceKey), extraHeaders);
      }
      if (request.method === 'PUT' && pathname === '/api/assessment') {
        const b = await request.json().catch(() => ({}));
        const cls = c.userClass(user.id);
        const name = normAssessment(b.assessmentName);
        let target = db.assessments.find(a => a.classId === cls.id && a.name === name);
        db.assessments.forEach(a => { if (a.classId === cls.id) a.active = false; });
        if (!target) {
          target = { id: makeId('asmt'), classId: cls.id, name, schoolDateType: '', schoolDate: '', active: true, createdAt: nowIso() };
          db.assessments.push(target);
        } else target.active = true;
        await saveWorkspace(cfg, workspaceKey, db);
        return jsonResp(200, stateForUser(cfg, db, user, workspaceKey), extraHeaders);
      }
      if (request.method === 'POST' && pathname === '/api/subjects') {
        const b = await request.json().catch(() => ({}));
        const cls = c.userClass(user.id);
        const name = String(b.name || '').trim();
        if (!name) return jsonResp(400, { error: 'Subject name required' }, extraHeaders);
        db.subjects.push({ id: makeId('sub'), classId: cls.id, name, active: true, createdAt: nowIso() });
        await saveWorkspace(cfg, workspaceKey, db);
        return jsonResp(201, stateForUser(cfg, db, user, workspaceKey), extraHeaders);
      }
      const subM = pathname.match(/^\/api\/subjects\/([^/]+)$/);
      if (subM && request.method === 'DELETE') {
        const s = db.subjects.find(x => x.id === decodeURIComponent(subM[1]));
        if (s) { s.active = false; s.removedAt = nowIso(); }
        await saveWorkspace(cfg, workspaceKey, db);
        return jsonResp(200, stateForUser(cfg, db, user, workspaceKey), extraHeaders);
      }
      if (request.method === 'POST' && pathname === '/api/pupils') {
        const b = await request.json().catch(() => ({}));
        const cls = c.userClass(user.id);
        const name = String(b.name || `${b.firstName || ''} ${b.surname || ''}`).trim();
        if (!name) return jsonResp(400, { error: 'Pupil name required' }, extraHeaders);
        db.pupils.push({ id: makeId('pup'), classId: cls.id, name, firstName: String(b.firstName || '').trim(), surname: String(b.surname || '').trim(), sex: String(b.sex || '').toUpperCase().slice(0, 1), examNo: String(b.examNo || '').trim(), parentPhone: String(b.parentPhone || '').trim(), comments: {}, active: true, createdAt: nowIso() });
        await saveWorkspace(cfg, workspaceKey, db);
        return jsonResp(201, stateForUser(cfg, db, user, workspaceKey), extraHeaders);
      }
      const pupC = pathname.match(/^\/api\/pupils\/([^/]+)\/comment$/);
      if (pupC && request.method === 'PUT') {
        const b = await request.json().catch(() => ({}));
        const asmt = c.userAssessment(user.id);
        const p = db.pupils.find(x => x.id === decodeURIComponent(pupC[1]));
        if (p && asmt) { p.comments = p.comments || {}; p.comments[asmt.id] = String(b.comment || ''); }
        await saveWorkspace(cfg, workspaceKey, db);
        return jsonResp(200, { saved: true, state: stateForUser(cfg, db, user, workspaceKey) }, extraHeaders);
      }
      const pupM = pathname.match(/^\/api\/pupils\/([^/]+)$/);
      if (pupM && request.method === 'DELETE') {
        const p = db.pupils.find(x => x.id === decodeURIComponent(pupM[1]));
        if (p) { p.active = false; p.removedAt = nowIso(); }
        await saveWorkspace(cfg, workspaceKey, db);
        return jsonResp(200, stateForUser(cfg, db, user, workspaceKey), extraHeaders);
      }
      if (request.method === 'PUT' && pathname === '/api/results') {
        const b = await request.json().catch(() => ({}));
        const cls = c.userClass(user.id), asmt = c.userAssessment(user.id);
        const allowedP = new Set(c.classPupils(cls.id).map(p => p.id));
        const allowedS = new Set(c.classSubjects(cls.id).map(s => s.id));
        for (const r of (Array.isArray(b.rows) ? b.rows : [])) {
          if (!allowedP.has(r.pupilId) || !allowedS.has(r.subjectId)) continue;
          db.marks[c.markKey(asmt.id, r.pupilId, r.subjectId)] = cleanMark(r.mark);
        }
        await saveWorkspace(cfg, workspaceKey, db);
        return jsonResp(200, { saved: true, at: nowIso() }, extraHeaders);
      }

      return jsonResp(404, { error: 'Not found' }, extraHeaders);
    } catch (err) {
      console.error('[WORKER-ERROR]', err && err.stack || err);
      return jsonResp(err?.status || 500, { error: err?.message || 'Server error' });
    }
  }
};
