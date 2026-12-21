# Speech Studio — Persona Library Service (opcional, self-hosted)

Servicio HTTP `/v1` independiente (FastAPI + SQLite + almacenamiento local) para ejecutar una biblioteca Persona dinámica en local o en un contenedor Docker propio.

**No es obligatorio desplegar este servicio**: la opción recomendada y gratuita para publicar una biblioteca de voces Persona es un **catálogo estático en un dataset de Hugging Face** (`index.json` + `audio/`), generado con `scripts/persona_catalog.py`.

## Endpoints

- `GET /v1/health`
- `GET /v1/personas?q=&language=&origin=&page=&page_size=`
- `GET /v1/personas/{persona_id}`
- `GET /v1/personas/{persona_id}/audio` (incluye cabecera `X-Persona-SHA256`)
- `POST /v1/personas` (multipart `metadata` + `audio`, requiere Bearer token en `PERSONA_WRITE_TOKEN` y `consent.speaker_consent_confirmed = true`)
- `DELETE /v1/personas/{persona_id}` (requiere Bearer token)

## Ejecución local de prueba

```powershell
$env:PERSONA_DATA_DIR = "$env:TEMP\persona-svc-data"
$env:PERSONA_WRITE_TOKEN = "dev-token-local"
$env:PERSONA_AUTOSTART_APP = "1"
uvicorn app:app --host 127.0.0.1 --port 8080
```

## Ejecución con Docker (alternativa self-hosted)

```bash
docker build -t speech-studio-persona:local services/persona
docker run --rm -p 8080:8080 \
  -e PERSONA_WRITE_TOKEN="<token-aleatorio-fuerte>" \
  -v persona-data:/data \
  speech-studio-persona:local
```

Consentimiento: `POST /v1/personas` **rechaza** uploads sin `consent.speaker_consent_confirmed=true`. No publicar clips de terceros sin autorización escrita.

## Catálogo estático en Hugging Face (recomendado)

```powershell
python scripts/persona_catalog.py check personas
python scripts/persona_catalog.py build personas dataset
```

Sube el contenido de `dataset/` (`index.json` y `audio/`) a un dataset público de Hugging Face y configura su URL (`https://huggingface.co/datasets/<usuario>/<repo>`) en **Persona → Configurar fuente → Biblioteca remota**.

### xyz-Ioquendo

El pack vertical (`packs/xyz-ioquendo/`) no se publica automáticamente en Persona. El catálogo completo (~453 voces) permanece bloqueado hasta revisión de licencia; ver `docs/packs/xyz-ioquendo.md`.
