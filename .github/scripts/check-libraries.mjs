// Checks every library CourtHub uses against the public list of known security holes (https://osv.dev).
// Fails on high and critical ones; lists the rest. Only library names and versions are sent.
//   cd backend && ./mvnw -q dependency:list -DoutputFile=target/libs.txt && cd ..
//   node .github/scripts/check-libraries.mjs backend/target/libs.txt bff/package-lock.json frontend/package-lock.json
import { readFileSync } from 'node:fs';

// Accepted for now: advisory id → why, and the date it must be looked at again (the check fails again after it).
// Example: 'GHSA-xxxx-xxxx-xxxx': { until: '2027-01-31', why: 'we never call the affected function' }
// These have no free fix for Spring Boot 3.5; the way out is Spring Boot 4. Recheck the reason if the code named here changes.
const until = '2027-03-31';
const ACCEPTED = {
  'GHSA-qrf8-rpgm-gx6r': { until, why: 'EndpointRequest and PathRequest are not used' },
  'GHSA-53cv-4frm-9p27': { until, why: 'only WebFlux on Jetty; we run Spring MVC on Tomcat' },
  'GHSA-96vf-qc2m-7q49': { until, why: 'no endpoint binds form or query fields onto an object; bodies are JSON (@RequestBody)' },
  'GHSA-cqhh-73qg-8434': { until, why: 'only functional routes; our live updates use SseEmitter in controllers' },
  'GHSA-j9f9-w8pj-32f8': { until, why: 'no view fragments are rendered' },
  'GHSA-pc63-qcmh-9cmg': { until, why: 'XsltView is not used' },
};

const API = 'https://api.osv.dev/v1';

async function call(path, body) {
  for (let attempt = 1; ; attempt++) {
    try {
      const r = await fetch(API + path, { method: body ? 'POST' : 'GET', body: body && JSON.stringify(body), signal: AbortSignal.timeout(20000) });
      if (!r.ok) throw new Error(`${path}: HTTP ${r.status}`);
      return await r.json();
    } catch (e) {
      if (attempt === 4) throw e;
      await new Promise(done => setTimeout(done, attempt * 2000));
    }
  }
}

/** Maven's dependency:list, or an npm lock file. */
function libraries(file) {
  const text = readFileSync(file, 'utf8');
  const found = [];
  if (file.endsWith('.json')) {
    for (const [path, p] of Object.entries(JSON.parse(text).packages)) {
      if (!path.includes('node_modules/') || p.link) continue;
      found.push({ ecosystem: 'npm', name: p.name || path.split('node_modules/').pop(), version: p.version });
    }
  } else {
    for (const line of text.split('\n')) {
      // group:artifact:type[:classifier]:version:scope
      const parts = line.replace(/\u001b\[[0-9;]*m/g, '').trim().split(/\s/)[0].split(':');
      if (parts.length >= 5) found.push({ ecosystem: 'Maven', name: `${parts[0]}:${parts[1]}`, version: parts.at(-2) });
    }
  }
  if (!found.length) throw new Error(`No libraries found in ${file}`);
  console.log(`${file}: ${found.length} libraries`);
  return found.map(l => ({ ...l, file }));
}

const files = process.argv.slice(2);
if (!files.length) throw new Error('Give the library lists to check');
const libs = files.flatMap(libraries);

const hits = new Map(); // advisory id → libraries
let pending = libs.map(l => ({ lib: l, token: undefined }));
while (pending.length) {
  const batch = pending.splice(0, 500);
  const { results } = await call('/querybatch', {
    queries: batch.map(({ lib, token }) => ({ package: { ecosystem: lib.ecosystem, name: lib.name }, version: lib.version, page_token: token })),
  });
  if (results?.length !== batch.length) throw new Error('Unexpected answer from osv.dev');
  results.forEach((r, i) => {
    for (const v of r.vulns || []) hits.set(v.id, [...(hits.get(v.id) || []), batch[i].lib]);
    if (r.next_page_token) pending.push({ lib: batch[i].lib, token: r.next_page_token });
  });
}

const today = new Date().toISOString().slice(0, 10);
let bad = 0;
for (const [id, used] of hits) {
  const v = await call('/vulns/' + id);
  if (v.withdrawn) continue;
  // No rating (malicious packages, brand new reports) counts as serious.
  const level = String(v.database_specific?.severity || 'UNRATED').toUpperCase();
  const names = new Set(used.map(l => l.name));
  const fixed = [...new Set((v.affected || []).filter(a => names.has(a.package?.name))
    .flatMap(a => a.ranges || []).flatMap(r => r.events || []).map(e => e.fixed).filter(Boolean))];
  const ok = ACCEPTED[id] && ACCEPTED[id].until >= today;
  const serious = !['LOW', 'MODERATE', 'MEDIUM'].includes(level) && !ok;
  if (serious) bad++;
  console.log(`\n${serious ? 'FIX' : ok ? 'ACCEPTED' : 'NOTE'} ${level} ${id}: ${v.summary || ''}`);
  for (const l of new Set(used.map(u => `${u.name} ${u.version} (${u.file})`))) console.log(`  in ${l}`);
  if (ok) console.log(`  accepted until ${ACCEPTED[id].until}: ${ACCEPTED[id].why}`);
  console.log(`  fixed in: ${fixed.join(', ') || 'no fix yet'}\n  https://osv.dev/vulnerability/${id}`);
}
console.log(`\n${libs.length} libraries checked, ${hits.size} known holes, ${bad} to fix now.`);
if (bad) process.exitCode = 1;
