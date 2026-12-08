/**
 * Aura Central Bug Hub Relay (Cloudflare Worker — zero dependencies, free tier: 100k req/day).
 *
 * Receives deduplicated diagnostic batches from Aura v2.9.10+ phones and routes them into
 * `darce07/aura-releases` GitHub Issues:
 * - Deduplicates open issues by `fp:<fingerprint>` (adds a "+1 dispositivo" comment instead of spam).
 * - Creates labeled Issues (`auto-report` + category label: crash, system-exit, freeze-anr,
 *   ram-memory, battery-thermal, duplicate-task, playback-error).
 * - Keeps the GitHub token strictly encrypted as a Cloudflare Worker secret (`env.GITHUB_TOKEN`),
 *   NEVER embedded inside Aura.apk.
 */

const DEFAULT_REPO = "darce07/aura-releases";
const ALLOWED_LABELS = new Set([
  "crash",
  "system-exit",
  "freeze-anr",
  "ram-memory",
  "battery-thermal",
  "duplicate-task",
  "playback-error",
  "warning",
]);

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
    },
  });
}

function cleanStr(v, maxLen = 200) {
  if (typeof v !== "string") return "";
  return v.replace(/\r/g, "").trim().slice(0, maxLen);
}

async function ghRequest(path, token, method = "GET", payload = null) {
  const res = await fetch(`https://api.github.com${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28",
      "User-Agent": "Aura-Central-Bug-Relay/1.0",
      ...(payload ? { "Content-Type": "application/json" } : {}),
    },
    body: payload ? JSON.stringify(payload) : undefined,
  });
  const text = await res.text();
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = { raw: text };
  }
  return { ok: res.ok, status: res.status, data };
}

export default {
  async fetch(request, env) {
    if (request.method === "GET") {
      return jsonResponse({ ok: true, service: "aura-bug-hub-relay" });
    }
    if (request.method !== "POST") {
      return jsonResponse({ error: "Method Not Allowed" }, 405);
    }

    const expectedKey = (env.AURA_CLIENT_KEY || "aura-ingest-v1").trim();
    const providedKey = (request.headers.get("X-Aura-Client") || "").trim();
    if (!providedKey || providedKey !== expectedKey) {
      return jsonResponse({ error: "Unauthorized client" }, 401);
    }

    const ghToken = (env.GITHUB_TOKEN || "").trim();
    if (!ghToken) {
      return jsonResponse({ error: "GITHUB_TOKEN secret not configured" }, 500);
    }

    let payload;
    try {
      const rawText = await request.text();
      if (rawText.length > 64 * 1024) {
        return jsonResponse({ error: "Payload too large" }, 413);
      }
      payload = JSON.parse(rawText);
    } catch {
      return jsonResponse({ error: "Invalid JSON" }, 400);
    }

    if (!payload || payload.app !== "Aura" || !Array.isArray(payload.events)) {
      return jsonResponse({ error: "Invalid Aura payload" }, 400);
    }

    const repo = (env.TARGET_REPO || DEFAULT_REPO).trim();
    const versionName = cleanStr(payload.versionName, 32) || "unknown";
    const versionCode = Number(payload.versionCode) || 0;
    const deviceId = cleanStr(payload.deviceId, 24) || "anon";
    const manufacturer = cleanStr(payload.manufacturer, 48);
    const model = cleanStr(payload.model, 64);
    const device = cleanStr(payload.device, 48);
    const androidRelease = cleanStr(payload.androidRelease, 24);
    const androidSdk = Number(payload.androidSdk) || 0;
    const liveHealth = cleanStr(payload.liveHealth, 200);

    const events = payload.events.slice(0, 12);
    const results = [];

    for (const ev of events) {
      const severity = cleanStr(ev.severity, 24) || "ERROR";
      const labelRaw = cleanStr(ev.githubLabel, 32).toLowerCase();
      const categoryLabel = ALLOWED_LABELS.has(labelRaw) ? labelRaw : "playback-error";
      const tag = cleanStr(ev.tag, 64) || "Aura";
      const summary = cleanStr(ev.summary, 240);
      if (!summary) continue;
      const details = cleanStr(ev.details, 1800);
      const metrics = cleanStr(ev.metrics, 220) || liveHealth;
      const occurrences = Math.max(1, Math.min(999, Number(ev.occurrences) || 1));
      const fp = cleanStr(ev.fingerprint, 24).replace(/[^a-fA-F0-9_-]/g, "");
      const fpMarker = fp ? `fp:${fp}` : "";

      let existingIssueNumber = null;
      if (fpMarker) {
        const q = encodeURIComponent(`repo:${repo} is:issue is:open "${fpMarker}"`);
        const searchRes = await ghRequest(`/search/issues?q=${q}&per_page=1`, ghToken);
        if (searchRes.ok && searchRes.data?.items?.length > 0) {
          existingIssueNumber = searchRes.data.items[0].number;
        }
      }

      if (existingIssueNumber) {
        const commentBody = [
          `### +1 reporte automático desde dispositivo`,
          `- **Dispositivo:** ${manufacturer} ${model} (\`${device}\`) · ID \`${deviceId}\``,
          `- **Android:** ${androidRelease} (API ${androidSdk}) · **Aura:** v${versionName} (build ${versionCode})`,
          `- **Ocurrencias locales:** ×${occurrences}`,
          metrics ? `- **Métricas:** ${metrics}` : null,
          details ? `\n\`\`\`text\n${details.slice(0, 900)}\n\`\`\`` : null,
        ]
          .filter(Boolean)
          .join("\n");

        const cRes = await ghRequest(
          `/repos/${repo}/issues/${existingIssueNumber}/comments`,
          ghToken,
          "POST",
          { body: commentBody }
        );
        results.push({ fp, action: "commented", issue: existingIssueNumber, ok: cRes.ok });
      } else {
        const title = `[${severity}] ${tag}: ${summary.slice(0, 78)}`;
        const body = [
          `### Resumen automático de Aura`,
          `- **Gravedad:** \`${severity}\` (${occurrences > 1 ? `×${occurrences} veces` : "1 vez"})`,
          `- **Módulo:** \`${tag}\``,
          fpMarker ? `- **Huella única:** \`${fpMarker}\`` : null,
          `- **Aura:** v${versionName} (build ${versionCode})`,
          `- **Dispositivo:** ${manufacturer} ${model} (\`${device}\`) · ID anónimo \`${deviceId}\``,
          `- **Android:** ${androidRelease} (API ${androidSdk})`,
          metrics ? `- **Métricas del dispositivo:** ${metrics}` : null,
          ``,
          `### Detalle`,
          summary,
          details ? `\n### Traza técnica\n\`\`\`text\n${details}\n\`\`\`` : null,
        ]
          .filter(Boolean)
          .join("\n");

        const labels = Array.from(new Set(["auto-report", categoryLabel]));
        const createRes = await ghRequest(`/repos/${repo}/issues`, ghToken, "POST", {
          title,
          body,
          labels,
        });
        results.push({
          fp,
          action: "created",
          issue: createRes.data?.number || null,
          ok: createRes.ok,
        });
      }
    }

    return jsonResponse({ ok: true, processed: results.length, results });
  },
};
