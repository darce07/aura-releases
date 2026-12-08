# Aura Central Bug Hub Relay

Este micro-relé gratuito en **Cloudflare Workers** recibe automáticamente los reportes deduplicados de todos los celulares con **Aura v2.9.10+** (crashes, salidas del SO, bloqueos UI/ANR, RAM alta, drenaje de batería/temperatura, errores de reproducción y tareas duplicadas) y los centraliza como Issues etiquetados en **`darce07/aura-releases`**.

> **Seguridad:** El token de GitHub jamás viaja dentro de `Aura.apk` ni se sube a este repositorio; vive cifrado como secreto privado dentro de tu Cloudflare Worker.

## Activación en 3 pasos (sin recompilar Aura.apk)

1. **Despliega el Worker gratuito en Cloudflare** (plan gratis: 100,000 reportes/día):
   ```bash
   cd telemetry-worker
   npx wrangler login
   npx wrangler deploy
   ```
   Anota la URL HTTPS que te devuelve Cloudflare (por ejemplo `https://aura-bug-hub-relay.<tu-subdominio>.workers.dev`).

2. **Guarda un GitHub Fine-Grained Token (permiso solo `Issues: Read & Write` en `darce07/aura-releases`)** como secreto del Worker:
   ```bash
   npx wrangler secret put GITHUB_TOKEN
   ```

3. **Activa todos los celulares al instante** editando `telemetry-config.json` en la raíz de `darce07/aura-releases`:
   ```json
   {
     "enabled": true,
     "endpoint": "https://aura-bug-hub-relay.<tu-subdominio>.workers.dev",
     "clientKey": "aura-ingest-v1",
     "repo": "darce07/aura-releases"
   }
   ```

A partir de ese momento, **todos los celulares que ya tengan Aura v2.9.10+ instalado** descubrirán la configuración automáticamente y enviarán sus bugs a **Issues** de `darce07/aura-releases`, agrupando fallos repetidos por huella (`fp:...`) sin crear duplicados.
