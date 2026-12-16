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

## Cómo usar la herramienta (paso a paso)

La app se abre en <http://localhost:3000> (con `make up` ya levantado). El orden recomendado es:
**subir → preparar → crear proyecto → (transcribir) → cortar/detectar → overlays/subtítulos/audio →
exportar**. El vídeo original nunca se modifica: todo lo que editas se guarda como cortes en la
EDL del proyecto y puedes volver atrás desde el historial.

### 1. Sube el vídeo

1. Entra en **Biblioteca** y arrastra un vídeo vertical (o pulsa la zona de subida para
   elegirlo). Formatos: MP4, MOV, M4V, WEBM o MKV.
2. Espera a que termine la subida. El original se guarda en
   `~/VideoStudio/uploads/<id>/original.<ext>` y se marca como solo lectura.
3. En la lista del vídeo pulsa **Preparar** (si no se preparó solo). Genera el proxy 720p,
   la miniatura y la onda de audio; verás el progreso en la propia tarjeta.
   - Es imprescindible para editar con fluidez y para la previsualización.
   - Si has grabado desde la propia app (**Grabar**), el proxy y el proyecto se crean solos.

### 2. Crea el proyecto

1. Ve a **Proyectos**.
2. En **Nuevo proyecto**, elige el vídeo de la lista y escribe un nombre (opcional).
3. Pulsa **Crear proyecto**. Se abre el editor del proyecto (`#/projects/<id>`).
   - Hay un proyecto por vídeo; el vídeo original se conserva aunque borres el proyecto.

### 3. Edita los cortes

El editor sigue un flujo guiado de 10 pasos numerados en la columna derecha:
1 Línea de tiempo → 2 Transcripción (opcional) → 3 Silencios (opcional) → 4 Marcadores
(opcional) → 5 Sugerencias IA (opcional) → 6 Cortes → 7 Overlays (opcional) →
8 Subtítulos y audio → 9 Autoedición (opcional) → 10 Exportar. Las tarjetas opcionales
llevan la etiqueta «Opcional» y **Exportar** queda siempre al final; el **Historial de
versiones** está justo antes para poder restaurar antes de exportar.

A la izquierda tienes el reproductor (con el proxy) y la línea de tiempo:
verde = tramos conservados, rojo = cortes. Los botones **Proxy** / **Vista final** cambian
entre ver el proxy original y ver la composición final con subtítulos, overlays y branding.

- **Cortes manuales**: escribe `Entra (s)` y `Sale (s)` con los tiempos del vídeo original, o
  usa **Usar posición** en la reproducción, y pulsa **Añadir corte**. La tabla **Cortes** los
  lista; puedes activarlos/desactivarlos, cambiar su rango o borrarlos.
- **Detectar silencios**: en la tarjeta **Silencios** elige el preset y pulsa **Detectar**.
  - La detección **solo propone**: aparece la lista de rangos candidatos con casilla; marca
    los que quieras y pulsa **Aplicar N cortes**. Hasta entonces no se toca la EDL.
  - **Si tu grabación tiene ruido de fondo** (calle, ventilador, música de ambiente…), el
    umbral por defecto (`Normal`, −35 dB) puede no encontrar nada porque el ruido nunca baja
    de −35 dB. En el campo **Umbral** escribe un valor menos negativo, por ejemplo **−20**
    (o prueba −25), y vuelve a pulsar **Detectar**. El preset define el umbral y la duración
    mínima; el campo Umbral solo sustituye el umbral. Un vídeo con mucho ruido puede dar
    muchos candidatos: revisa y aplica solo los tramos que tengan sentido.
  - El resultado guarda el número de silencios, el nivel medio y el umbral usados; puedes
    repetir la detección con otro umbral cuando quieras.
- **Por texto (F3)**: si transcribes el vídeo, en la tarjeta **Transcripción** puedes
  seleccionar palabras (clic en la primera y en la última; `Esc` cancela) y pulsar **Cortar
  selección**; también puedes quitar todas las muletillas con **Quitar muletillas (N)** o
  buscar una palabra. La transcripción se genera con **Transcribir** (local, faster-whisper
  en GPU). Re-transcribir sustituye el texto pero no toca los cortes.
  - **Corregir errores de transcripción/subtítulos**: pulsa **Corregir texto** en la tarjeta
    **Transcripción**; cada palabra se vuelve editable. Cambia las palabras mal capturadas
    (o con acentos/puntuación incorrectos), pulsa **Guardar cambios** (o Enter). Se
    conservan los tiempos de cada palabra y los subtítulos y la exportación usan el texto
    corregido; las muletillas se recalculan con el texto nuevo. **Cancelar** o `Esc` no
    guarda nada.
- **Historial**: cada cambio crea una versión (v1, v2…). **Restaurar** no viaja al pasado:
  añade una versión nueva con el estado elegido, así que también restaurar se puede deshacer.

### 4. Añade overlays, subtítulos, audio y composición avanzada

- **Overlays y anotaciones**: primero sube imágenes o clips en **Medios** (`#/media`, PNG/JPG/
  WEBP/GIF o MP4/MOV/M4V/WEBM). En el editor, **Overlays y anotaciones → Overlay / Anotación**:
  elige medio o forma (flecha, círculo, rectángulo, subrayado, resaltado), layout
  (`fullscreen`, `pip`, `split_top`, `split_bottom`, `free`), animación y anclaje por tiempo
  de origen o por palabras de la transcripción. Si un corte elimina todo su rango, el overlay
  se marca como **huérfano** (no se borra): desactiva el corte, reancla o bórralo.
- **Subtítulos y audio**: en **Subtítulos y audio**, activa **Subtítulos animados**, elige un
  preset (Clásico/Caja/Impacto) o ajusta tamaño/posición/color/animación (`Palabra
  resaltada`, `Pop`, `Bounce`, `Karaoke`, `Frase entera`). Puedes guardar estilos con nombre.
  En la misma tarjeta activa EQ/compresor, reducción de ruido (`afftdn`), normalización a
  −14 LUFS y música de fondo (subir archivo, volumen, ducking). La cadena de audio se aplica
  al exportar; la preview suena con el proxy sin procesar.
- **Composición avanzada**: marca de agua (elige una imagen de **Medios**), barra de progreso,
  tarjeta de gancho al inicio (puedes copiar un gancho de las sugerencias IA con **Usar como
  tarjeta**) y transición entre tramos (`Corte seco` o `Fundido a negro + audio`). Pulsa
  **Guardar ajustes**; el reproductor en **Vista final** los muestra en vivo.

### 5. Exporta el vídeo

1. En la tarjeta **Exportar** pulsa **Exportar vídeo**. Si hay subtítulos activos necesitas una
   transcripción; si no la hay, la app te avisa antes de empezar.
2. El job pasa por `render` (Remotion), `audio` (FFmpeg) y `encode` (NVENC preferido hasta
   CPU). Puedes **Pausar/Reanudar** o **Cancelar** sin dejar ficheros a medias.
3. Al terminar aparece **Abrir MP4** y el archivo queda en `~/VideoStudio/exports/<id>.mp4`
   (1080×1920, 30 fps, H.264 + AAC, `faststart`). La tarjeta muestra el historial de exports;
   cada export guarda un snapshot de lo que se renderizó.

### 6. Opcional: grabar, automatizar y usar IA

- **Grabar** (`#/record`): activa cámara y micrófono, elige guion y teleprompter (con guiones
  guardados en SQLite), graba con cuenta atrás de 3 s. Durante la grabación: `M` abre/cierra
  una toma falsa y `N` deja una nota. Al detener se crean el vídeo, el proyecto y los
  marcadores; en el editor puedes convertir un retake en corte desde la tarjeta **Marcadores**.
- **Autoedición** (tarjeta en el editor): guarda una receta (quitar silencios con preset,
  quitar muletillas, activar subtítulos y exportar al terminar) y pulsa **Autoeditar**. Es
  determinista (no usa IA) y cada paso deja una versión restaurable.
- **Carpeta vigilada** (`#/automations`): actívala y copia vídeos en `~/VideoStudio/watch/`.
  La app espera a que el archivo esté estable, lo copia a la biblioteca (dedupe SHA-256),
  prepara el proxy y crea el proyecto; el archivo original de `watch/` no se mueve ni se borra.
  Está desactivada por defecto.
- **IA** (`#/ai` y tarjeta **Sugerencias IA**): añade un proveedor OpenAI-compatible (Ollama o
  llama.cpp en local recomendados; OpenRouter/opencode/custom también). Las claves se guardan
  cifradas y solo se muestra `****abcd`. **Probar conexión** comprueba latencia, modelos y un
  chat mínimo; el chat de prueba usa SSE y se puede cancelar. Para proveedores de Internet hay
  que confirmar explícitamente antes de enviar contenido del proyecto. En el editor puedes
  generar sugerencias de cortes, clips, gancho, traducción u overlays: se guardan como
  propuestas y **nada se aplica solo**; aplica las que quieras y el resto descártalas.

### 7. Parar y hacer copia de seguridad

```bash
make down      # para los contenedores (los datos de ~/VideoStudio se conservan)
make backup    # copia consistente de la base de datos y metadatos en ~/VideoStudio/backups
make up        # vuelve a arrancar
```

La guía de problemas habituales está más abajo y en
[docs/troubleshooting.md](docs/troubleshooting.md).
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

### No detecta silencios

No es un fallo de la detección: el preset `Normal` considera silencio por debajo de
**−35 dB** y, si la grabación tiene ruido de fondo (calle, ventilador, música…), el audio
nunca baja de ese umbral. En la tarjeta **Silencios**, escribe un **Umbral** menos negativo
(por ejemplo **−20** o **−25** dB) y pulsa **Detectar**; revisa los candidatos y aplica solo
los que quieras. Puedes comprobarlo a mano con:

```bash
docker compose exec app ffmpeg -hide_banner -i /data/uploads/<videoId>/original.mp4 \
  -vn -af volumedetect -f null -
docker compose exec app ffmpeg -hide_banner -i /data/uploads/<videoId>/original.mp4 \
  -vn -af silencedetect=noise=-20dB:d=0.45 -f null -
```

Si aun así no hay rangos, el vídeo puede no tener pausas reales o el umbral sigue siendo
demasiado bajo; prueba con −15 dB. Más casos en [docs/troubleshooting.md](docs/troubleshooting.md).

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