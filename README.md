# Video Studio local

Editor **local** y **dockerizado** de monólogos verticales (9:16) para Reels, TikTok y
Shorts. El vídeo original nunca se modifica: todas las decisiones de edición viven en una
EDL en SQLite y se pueden deshacer.

- **Privacidad:** por defecto nada sale de tu máquina. Los proveedores de IA son opcionales
  y se marcan como 🟢 local, 🟡 LAN o 🔴 Internet antes de enviarles nada.
- **Solo Linux.** Probado en Linux Mint 22.3 / Ubuntu 24.04 con GPU NVIDIA + Intel.
- **En el host solo hace falta:** driver NVIDIA, Docker Engine con Compose v2 y NVIDIA
  Container Toolkit. FFmpeg, Node, Python y los modelos viven en contenedores.

## Estado

Fases **F0**, **F1**, **F2**, **F3**, **F4**, **F4b**, **F5**, **F6** y **F7** entregadas:

- **F0** — monorepo, Docker completo, diagnóstico de host/GPU, agentes y skills.
- **F1** — detección real de encoders (NVENC/QSV/VAAPI/CPU) con histórico, planificador de
  carriles, subida en streaming con hash y deduplicado, y proxies 720p + miniatura +
  waveform como trabajos de cola con progreso en vivo y cancelación.
- **F2** — proyectos con EDL no destructiva (cortes en source time), detección de silencios
  con presets que solo propone, historial de versiones restaurable, y pausa/reanudación de
  trabajos con `SIGSTOP`/`SIGCONT`.
- **F3** — transcripción local con faster-whisper y timestamps por palabra en el worker GPU,
  edición por texto (cortar selección y quitar muletillas) con versiones en el historial,
  texto sincronizado con el proxy y buscador.
- **F4** — composición Remotion real con subtítulos animados y preview con `@remotion/player`,
  cadena de audio (EQ/compresor, denoise `afftdn`, loudnorm −14 LUFS en dos pasadas,
  música con ducking) y export 1080×1920 H.264/AAC con NVENC, faststart, pausa,
  cancelación e historial.
- **F4b** — biblioteca de medios (`#/media`) con miniaturas y dedupe, overlays de
  imagen/clip con layouts (`fullscreen`, `pip`, `split_top`, `split_bottom`, `free`),
  animaciones y anclaje a tiempo o palabras, anotaciones vectoriales SVG, estado de
  huérfanos al cortar, versiones conjuntas cortes+overlays y render en preview/export.
- **F5** — página Grabar (`#/record`) con cámara/micro por `getUserMedia`, canvas
  1080×1920, `MediaRecorder` WebM subido por chunks, teleprompter con guiones en SQLite,
  marcadores en vivo (M toma falsa / N nota), pines en la timeline y corte `retake`
  desde el editor.
- **F6** — proveedores IA OpenAI-compatible (`#/ai`: openrouter, opencode, ollama,
  llamacpp, custom) con claves AES-256-GCM, prueba de conexión, chat SSE cancelable,
  alcance de red 🟢/🟡/🔴 con confirmación obligatoria para Internet, y sugerencias
  aprobables (cortes, clips, gancho, traducción y overlays) con salida estructurada y
  fallback zod.
- **F7** — composición avanzada (marca de agua, barra de progreso, tarjeta de gancho,
  transición fade y subtítulos pop/bounce/karaoke), autoedición en un clic (`auto_edit`
  versionado + export) y carpeta vigilada `watch/` (`#/automations`).

Hardware validado en este equipo: RTX 500 Ada con NVENC (H.264/H.265 + decodificación CUDA),
VAAPI en la iGPU Intel y CPU. QSV no arranca con esta combinación driver/kernel y el
planificador cae a VAAPI; es esperado.

Todas las fases del roadmap están entregadas; ver `AGENTS.md`.

## Requisitos del host

| Componente | Versión / comprobación |
|---|---|
| Linux x86_64 | `uname -s` → Linux |
| Docker Engine + Compose v2 | `docker compose version` |
| Driver NVIDIA | `nvidia-smi` responde |
| NVIDIA Container Toolkit | `docker run --rm --gpus all ubuntu:24.04 nvidia-smi -L` |
| Intel iGPU (opcional) | `/dev/dri/renderD*` y `vainfo` |
| Espacio | ≥ 50 GB libres recomendados |

Comprueba todo con:

```bash
make host-check
```

> **Sin NVIDIA Container Toolkit, `make up` no arranca** (Compose no puede reservar la
> GPU). Para probar la app sin GPU mientras tanto, mira
> [docs/troubleshooting.md](docs/troubleshooting.md).

## Instalación paso a paso

### 1. Docker

```bash
sudo apt install docker.io docker-compose-v2
sudo usermod -aG docker "$USER"   # cierra sesión y vuelve a entrar
```

### 2. NVIDIA Container Toolkit

```bash
curl -fsSL https://nvidia.github.io/libnvidia-container/gpgkey \
  | sudo gpg --dearmor -o /usr/share/keyrings/nvidia-container-toolkit-keyring.gpg
curl -s -L https://nvidia.github.io/libnvidia-container/stable/deb/nvidia-container-toolkit.list \
  | sed 's#deb https://#deb [signed-by=/usr/share/keyrings/nvidia-container-toolkit-keyring.gpg] https://#g' \
  | sudo tee /etc/apt/sources.list.d/nvidia-container-toolkit.list
sudo apt update && sudo apt install -y nvidia-container-toolkit
sudo nvidia-ctk runtime configure --runtime=docker
sudo systemctl restart docker
```

Verifica: `docker run --rm --gpus all ubuntu:24.04 nvidia-smi -L`.

### 3. Permisos de la GPU Intel

```bash
getent group render          # p. ej. render:x:992:
ls -l /dev/dri/renderD*      # el nodo con driver iHD es el bueno
```

Pon ese GID en `.env` como `RENDER_GID`. Para pruebas manuales fuera de Docker:

```bash
sudo usermod -aG render "$USER"   # requiere cerrar sesión
```

### 4. Arrancar

```bash
make bootstrap    # crea .env con tus UID/GID y ~/VideoStudio
make host-check
make up
```

- Panel: <http://localhost:3000>
- Salud de la API: <http://localhost:3000/api/health>

### 5. Desarrollo (opcional)

```bash
make install      # pnpm install dentro del contenedor toolbox
make dev          # Vite con HMR en http://localhost:5173
make test
make typecheck
```

## Comandos

`make help` lista todos. Los más usados:

| Comando | Uso |
|---|---|
| `make up` / `make down` | levantar / parar |
| `make logs` | seguir logs de app y whisper |
| `make check-gpu` | probar NVENC/QSV/VAAPI de verdad (requiere toolkit NVIDIA) |
| `make check-gpu-cpu` | QSV/VAAPI/CPU sin reserva NVIDIA |
| `make backup` | snapshot consistente de la base + metadatos |
| `make clean-temp` | limpiar temporales y proxies huérfanos |
| `make agents-sync` / `make agents-check` | adaptadores de agentes |
| `make test-whisper` | tests pytest del worker de transcripción (etapa test, sin GPU) |
| `make skills-update` | actualizar skills vendorizadas |

Ollama es opcional: `docker compose --profile ollama up -d ollama`.

## Datos y backups

Todo vive en `${DATA_DIR}` (por defecto `~/VideoStudio`):

```
uploads/  originales subidos (nunca se modifican)
media/    biblioteca de imágenes y clips
proxies/  proxies 720p para edición
temp/     temporales de trabajos (limpieza automática)
exports/  renders finales
db/       videostudio.db (SQLite + WAL) y secret.key
watch/    carpeta vigilada (F7)
backups/  snapshots de la base
```

`make backup` crea `/data/backups/videostudio-<fecha>.tar.gz` con un snapshot SQLite
(API de backup, no copia de ficheros) y un `metadata.json`. No incluye los medios pesados.

## Privacidad y claves

- La API escucha solo en `127.0.0.1` a través de los puertos publicados.
- Las claves de proveedores de IA se guardan cifradas (AES-256-GCM) con una clave local en
  `/data/db/secret.key`, y al frontend solo llega `****abcd`.
- Los logs nunca incluyen claves ni el contenido de las peticiones.
- Antes de enviar una transcripción a un proveedor 🔴 se pide confirmación explícita.

## Troubleshooting

Guía completa: [docs/troubleshooting.md](docs/troubleshooting.md). Arquitectura:
[docs/architecture.md](docs/architecture.md).

### NVENC falla dentro del contenedor

1. Comprueba que el contenedor tiene `NVIDIA_DRIVER_CAPABILITIES=compute,video,utility`.
2. `docker run --rm --gpus all ubuntu:24.04 nvidia-smi -L` debe funcionar en el host.
3. Tras cambiar el runtime de Docker: `sudo systemctl daemon-reload && sudo systemctl restart docker`.
4. Si aparece `OpenEncodeSessionEx failed`, es el límite de sesiones NVENC: baja la
   concurrencia del carril (por defecto 2) o usa QSV.
5. `make check-gpu` muestra el stderr exacto de cada prueba.

### QSV no arranca

- oneVPL solo funciona en Intel Gen 12+ (Tiger Lake y posteriores). En CPUs anteriores usa
  VAAPI (el planificador lo hace solo).
- Si QSV devuelve `Function not implemented` pero `h264_vaapi` funciona en el mismo nodo,
  usa VAAPI: es un problema de la combinación driver iHD/kernel, no del contenedor.
- Comprueba el nodo correcto: `vainfo --display drm --device /dev/dri/renderD129`.
- Verifica que el contenedor recibe `/dev/dri` y el GID correcto (`RENDER_GID`).

### No se llega al servidor de IA de la LAN

- `llama-server` debe escuchar en `0.0.0.0` (`--host 0.0.0.0`), no en `127.0.0.1`.
- Abre el puerto en el firewall del host del modelo.
- Si está expuesto en la LAN, arráncalo con `--api-key`.
- Prueba desde el contenedor: `docker compose exec app curl -s http://IP:8080/health`.

### FFmpeg no encuentra una librería

El build de `app` falla a propósito si `ldd` detecta librerías sin resolver. Añade el
paquete correspondiente al `apt-get install` de `docker/app.Dockerfile`.

### La GPU ve 4 GB y Whisper/Ollama se quedan sin memoria

La RTX 500 Ada Laptop comparte VRAM entre NVENC, Whisper y Ollama. Deja Ollama parado
mientras transcribes o exportas, y usa `WHISPER_MODEL=small` con `int8_float16`.

## Licencia de Remotion

Remotion es gratuita para uso individual y para organizaciones de hasta 3 personas. Si tu
uso encaja, no necesitas nada más; si no, consulta <https://www.remotion.dev/license>.
Este repositorio no compra licencias automáticamente.

## Para agentes de código

Lee `AGENTS.md`. Es la fuente única; `CLAUDE.md` solo lo importa. Las skills viven en
`.agents/skills/` y los roles en `.agents/agents/`; `make agents-sync` genera los formatos
de cada agente y `make agents-check` falla si hay desincronización. Revisión de skills
vendorizadas: `docs/skills.md`. Decisiones y versiones consultadas: `docs/agents.md`.