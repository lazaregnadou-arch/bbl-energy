/* ============ BBL ENERGY — RAPPORTS INTELLIGENTS (section 19) : planification et rédaction ============
   - Planification côté serveur, indépendante des téléphones : 08h00 heure de Côte d'Ivoire (Africa/Abidjan = UTC+0).
     Journalier chaque jour (veille + cumul du mois), hebdomadaire le lundi (semaine précédente lun→dim),
     mensuel le 1er (mois civil précédent). Clé unique type|période|périmètre : aucun doublon, relance sans doublon.
   - Les chiffres proviennent EXCLUSIVEMENT du moteur (agrégats vérifiés). La rédaction par défaut est automatique
     (modèle de texte, sans service externe). Un fournisseur IA peut être activé après validation du DCM
     (variables AI_PROVIDER=anthropic et AI_API_KEY) : il ne fait que reformuler, et tout texte contenant un nombre
     absent des agrégats est rejeté (on conserve alors la rédaction automatique).
   - Appel HTTP direct (fetch intégré à Node) : le serveur BBL n'a volontairement aucune dépendance npm. */
'use strict';
const DAY = 864e5;
const HOUR_LOCAL = +(process.env.REPORT_HOUR || 8); // 08h00 Abidjan = 08h00 UTC

/* liste des éditions dues à l'instant t (fonction pure, testée) */
function dueEditions(t) {
  const d = new Date(t); if (d.getUTCHours() < HOUR_LOCAL) return [];
  const day0 = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
  const out = [];
  // journalier : journée précédente (le cumul du mois est ajouté dans le contenu)
  out.push({ type: 'daily', from: day0 - DAY, to: day0, key: 'daily|' + iso(day0 - DAY) });
  if (d.getUTCDay() === 1) out.push({ type: 'weekly', from: day0 - 7 * DAY, to: day0, key: 'weekly|' + iso(day0 - 7 * DAY) });
  if (d.getUTCDate() === 1) { const pm = Date.UTC(d.getUTCFullYear(), d.getUTCMonth() - 1, 1); out.push({ type: 'monthly', from: pm, to: day0, key: 'monthly|' + iso(pm).slice(0, 7) }); }
  return out;
}
const iso = ts => new Date(ts).toISOString().slice(0, 10);

/* périmètres : national, chaque zone, chaque partenaire, chaque distributeur, + rapport dédié Responsable Communication */
function scopesOf(S) {
  const zones = [...new Set(S.pdvs.map(p => p.city).concat(S.orgs.filter(o => o.type !== 'BBL').map(o => o.city)).filter(Boolean))].sort();
  return [{ kind: 'national', id: 'CI' }].concat(zones.map(z => ({ kind: 'zone', id: z })))
    .concat(S.orgs.filter(o => o.type === 'Partenaire').map(o => ({ kind: 'partner', id: o.id })))
    .concat(S.orgs.filter(o => o.type === 'Distributeur').map(o => ({ kind: 'distributor', id: o.id })))
    .concat((S.portfolios || []).map(p => ({ kind: 'portfolio', id: p.id })))
    .concat([{ kind: 'rcom', id: 'CI' }]);
}

/* reformulation IA facultative — ne crée aucun chiffre */
const numbersIn = s => (String(s).match(/\d[\d\s .,]*\d|\d/g) || []).map(x => x.replace(/[\s .]/g, '').replace(',', '.'));
async function aiRewrite(text) {
  const provider = process.env.AI_PROVIDER, key = process.env.AI_API_KEY;
  if (provider !== 'anthropic' || !key) return { text, by: 'Rédaction automatique (sans IA externe)' };
  try {
    const r = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST', signal: AbortSignal.timeout(90000),
      headers: { 'content-type': 'application/json', 'x-api-key': key, 'anthropic-version': '2023-06-01', 'anthropic-beta': 'server-side-fallback-2026-07-01' },
      body: JSON.stringify({ model: process.env.AI_MODEL || 'claude-opus-5-5', max_tokens: 16000, fallbacks: 'default',
        system: 'Tu es l’assistant de rédaction du Directeur Commercial et Marketing de BBL Energy (Côte d’Ivoire). Reformule le rapport fourni en français professionnel, clair et concis, en conservant exactement la même structure (en-tête, synthèse, points d’attention, plan d’action, données manquantes). Règles absolues : ne jamais ajouter, modifier, arrondir ou calculer un chiffre, une date ou un pourcentage ; ne jamais inventer de cause ; distinguer constat, hypothèse et recommandation ; conserver la mention « RAPPORT PROVISOIRE » si elle figure. Réponds uniquement par le texte du rapport.',
        messages: [{ role: 'user', content: text }] })
    });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    const j = await r.json();
    if (j.stop_reason === 'refusal' || j.stop_reason === 'max_tokens') throw new Error('réponse incomplète (' + j.stop_reason + ')');
    const out = (j.content || []).filter(b => b.type === 'text').map(b => b.text).join('\n').trim();
    const allowed = new Set(numbersIn(text)); const bad = numbersIn(out).filter(n => !allowed.has(n));
    if (!out || bad.length) throw new Error('chiffres non vérifiés dans la reformulation : ' + bad.slice(0, 5).join(', '));
    return { text: out, by: 'Reformulation IA (' + (j.model || 'Claude') + ') — chiffres contrôlés' };
  } catch (e) { return { text, by: 'Rédaction automatique (IA indisponible : ' + String(e.message).slice(0, 120) + ')', aiError: String(e.message).slice(0, 200) }; }
}

module.exports = { dueEditions, scopesOf, aiRewrite, numbersIn, HOUR_LOCAL };
