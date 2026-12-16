# Troubleshooting

Empieza siempre por:

```bash
make host-check        # host: driver, Docker, toolkit, /dev/dri, datos
make ps                # estado de los contenedores
make logs              # logs de app y whisper
curl -s http://127.0.0.1:3000/api/health
```

## `make up` falla con `could not select device driver "nvidia"`

Falta el **NVIDIA Container Toolkit** (el driver por sí solo no basta). `make host-check`
lo marca como crítico.

```bash
sudo apt-get install -y nvidia-container-toolkit
sudo nvidia-ctk runtime configure --runtime=docker
sudo systemctl restart docker
docker run --rm --gpus all ubuntu:24.04 nvidia-smi -L
```

Si usas CDI: `sudo nvidia-ctk cdi generate --output=/etc/cdi/nvidia.yaml`.

Mientras no lo instales puedes validar la aplicación sin GPU:

```bash
docker compose build app
docker run --rm --device /dev/dri --group-add 992 \
  -v "$HOME/VideoStudio:/data" -p 127.0.0.1:3100:3000 videostudio/app:dev
make check-gpu-cpu    # QSV/VAAPI/CPU sin reserva NVIDIA
```

## NVENC falla dentro del contenedor

1. `NVIDIA_DRIVER_CAPABILITIES` debe incluir `video` (está en `compose.yaml`).
2. `docker run --rm --gpus all ubuntu:24.04 nvidia-smi -L` debe funcionar en el host.
3. Tras cambiar el runtime: `sudo systemctl daemon-reload && sudo systemctl restart docker`.
4. `OpenEncodeSessionEx failed` = límite de sesiones NVENC (2 por defecto en esta GPU).
5. `make check-gpu` muestra el stderr exacto de cada prueba.

## QSV falla pero VAAPI funciona

En este equipo (Meteor Lake, iHD 24.1) `h264_qsv` puede devolver
`Function not implemented` mientras que `h264_vaapi` sobre el **mismo** nodo funciona.
No es un fallo del contenedor: usa el carril VAAPI. Comprueba el nodo correcto con:

```bash
docker compose exec app vainfo --display drm --device /dev/dri/renderD129
```

`renderD128` suele ser la GPU NVIDIA (sin VAAPI); el nodo Intel es el que reporta
`Intel iHD driver`. El `RENDER_GID` de `.env` debe ser el GID del grupo `render`.

## El panel Hardware dice "GPU NVIDIA · No detectada"

Dentro del contenedor `nvidia-smi` solo existe si el toolkit NVIDIA está instalado y la
GPU reservada. Sin toolkit, la app funciona igual con VAAPI/CPU: el panel lo marca como
`Desconocido`, no como error. Cuando instales el toolkit, `make up` y un nuevo sondeo lo
rellenan.

## Los jobs fallan con `vaapi_device` / `Device creation failed: -5`

El planificador está construyendo los argumentos sin el nodo del sondeo. Comprueba que
`planEncoder` pasa `capability.device` a `buildVideoArgs` y que el test
`apps/server/test/encoder-plan.test.ts` (regresión de `-vaapi_device`) está en verde:

```bash
make test
```

Si el nodo es correcto y aun así falla, revisa `RENDER_GID` y que el dispositivo exista
dentro del contenedor: `docker compose exec app ls -l /dev/dri`.

## Un job queda `interrupted` al reiniciar

Es el comportamiento esperado: la cola no reanuda trabajo a medias, ni `running` ni
`paused` (el proceso ya no existe). Vuelve a lanzar `prepare` sobre el vídeo (los
derivados son regenerables) o envía el job de nuevo.

## Detectar silencios devuelve cero rangos

1. **Ruido de fondo (caso habitual)**: `silencedetect` compara con un umbral absoluto en
   dBFS. El preset normal usa −35 dB; si el ruido ambiente está por encima (en una grabación
   real de calle/supermercado el nivel medio puede ser −22 dB y las pausas quedarse en
   −25 dB), no hay ningún instante por debajo de −35 dB y salen 0 rangos. Escribe un
   **Umbral** mayor (menos negativo) en la tarjeta Silencios, por ejemplo `-20` (o `-15`),
   y vuelve a detectar; el `params.noiseDb` de la detección muestra el usado. Con ruido
   alto revisa y aplica solo los candidatos útiles: saldrán más rangos (pausas de 0,45 s y
   respiraciones).
2. `silencedetect` necesita `-loglevel info`; con `error` no imprime nada. Comprueba que
   el job pasa `logLevel: 'info'` al `FfmpegRunner`.
3. Si la grabación es muy baja (`volumedetect` < −45 dB) el job sube la ganancia **solo en
   el análisis** y lo deja en `params.gainDb`; la ganancia no cambia el umbral en dBFS
   frente al ruido.
4. El preset `agresivo` (−30 dB, 0,3 s) detecta pausas más cortas pero exige un fondo más
   silencioso que `normal`; en grabaciones ruidosas no sirve: usa el **Umbral** manual.
5. Comprueba que el audio existe: `ffprobe -show_streams` debe listar un stream de tipo
   `audio`.

## Un job pausado bloquea el carril

Es intencionado: `SIGSTOP` congela FFmpeg sin perder el trabajo y el carril sigue
ocupado. Reanuda o cancela el job para liberarlo; cancelar un job pausado hace
`SIGCONT` antes de `SIGTERM` para que el proceso atienda la señal.

## Restaurar una versión no “deshace” el historial

El historial es inmutable: restaurar **añade** una versión nueva con el snapshot elegido.
Si quieres volver al estado más reciente, restaura esa versión; las anteriores siguen ahí
para auditar.

## El usuario no puede escribir en `~/VideoStudio`

El contenedor corre con `PUID:PGID` de `.env`. Si los ficheros se crearon con otro UID:

```bash
id -u; id -g
make bootstrap        # vuelve a leer UID/GID del host
sudo chown -R "$(id -u):$(id -g)" ~/VideoStudio
```

## `pnpm` o los tipos fallan en un clon nuevo

`@videostudio/shared` se consume compilado (`dist/`). Los scripts raíz ya lo construyen:

```bash
make install
make typecheck
make test
```

Si ejecutas `pnpm` a mano en el toolbox, usa `pnpm test` / `pnpm typecheck` (raíz), no
`pnpm -r` directamente.

## Whisper arranca pero `cuda_devices` es 0

Significa que CTranslate2 no ve CUDA: normalmente falta el toolkit NVIDIA o la reserva
de GPU. El worker sigue respondiendo en CPU (muy lento) para no romper la app. Con GPU,
el modelo por defecto es `small` con `int8_float16` (4 GB de VRAM compartidos con NVENC).

## El panel carga en blanco

- Comprueba `curl -s http://127.0.0.1:3000/api/health`; si falla, mira `make logs`.
- En desarrollo (`make dev`) el panel está en `http://127.0.0.1:5173`.
- La UI debe mostrar un estado de error legible con la API caída, nunca pantalla en blanco.

## La UI del navegador integrado no arranca

Error `browser IPC directory must be owned by you with mode 0700`: es un problema del
entorno de escritorio de OpenCode, no de la aplicación. Verifica la UI con `curl`, con
otro navegador en `http://127.0.0.1:3000` o con `make dev`.

## Puertos ocupados

Todo se publica solo en `127.0.0.1`. Cambia `APP_PORT` (y `WEB_PORT` en desarrollo) en
`.env`; no edites `compose.yaml` para exponer en `0.0.0.0`.

## La transcripción falla con `metadata_errors`

`faster-whisper` 1.2 pasa `metadata_errors="ignore"` a `av.open`, argumento eliminado en
PyAV 19. El `pyproject.toml` del worker fija `av>=14,<19`; si ves
`open() got an unexpected keyword argument 'metadata_errors'`, reconstruye el worker:

```bash
docker compose build whisper && docker compose up -d whisper
docker compose exec whisper /opt/venv/bin/pip show av   # debe ser < 19
```

## La transcripción termina con 0 palabras

1. Si el audio no tiene voz (música, tono, silencio), `vad_filter` descarta los tramos y
   el resultado válido es 0 palabras. Comprueba el nivel con
   `ffmpeg -i original.mp4 -vn -af volumedetect -f null -`.
2. El primer trabajo descarga el modelo `small` en el volumen de modelos (necesita red la
   primera vez) y puede tardar más; los siguientes arrancan en segundos.
3. Si el worker devuelve error, `make logs` muestra el detalle; el job queda en `error` y
   no se guarda transcripción parcial.

## Una transcripción no se puede pausar (409)

Es intencionado: la transcripción es un flujo HTTP en streaming, no un proceso de FFmpeg.
Pausar responde `409`; cancela el job si necesitas pararlo. Solo puede correr una
transcripción a la vez para no competir por la VRAM de 4 GB.

## El export falla en la etapa `render` (Chrome / Remotion)

1. El render-worker usa Chrome Headless Shell cacheado en `/app/node_modules/.remotion`. En la imagen
   se descarga en la build con `remotion browser ensure`; si haces una build sin red o la caché
   no está, reconstruye: `docker compose build app && docker compose up -d app`.
2. `docker compose logs app` muestra el mensaje de Remotion o de Chrome (librerías que falten).
   El proceso va en su grupo (`detached`), así que cancelar un render debe dejar 0 procesos
   `render-worker`/`chrome-headless-shell` dentro del contenedor.
3. El render usa el original por HTTP en `http://127.0.0.1:3000/original/<id>/original.<ext>`;
   comprueba que la ruta existe en `/data/uploads` y que el servidor está escuchando mientras corre el job.
4. Para renders manuales, `concurrency=2` es la referencia en esta máquina. ProRes temporal
   (`temp/exports/<id>`) se borra siempre al terminar, fallar o cancelar; si quedara algo,
   `make clean-temp` borra carpetas con más de 24 h.

## El export no normaliza a −14 LUFS

`loudnorm` en modo JSON escribe en **stderr con nivel info**; el job usa `logLevel: 'info'` en las
dos pasadas. Si el audio es silencio total la medición devuelve `-inf` y el job omite la
normalización (queda un `warn` en logs, el export termina `done`). Verifica la salida con:

```bash
docker compose exec app ffmpeg -hide_banner -i /data/exports/<id>.mp4 -vn \
  -af loudnorm=print_format=json -f null - 2>&1 | tail -14
```

Objetivo: `input_i` entre −15 y −13 LUFS. El AAC puede subir un poco el true peak sobre −1,5 dB.

## Un export queda `paused` o no se puede borrar

Un export activo (`queued`, `running`, `paused`) no se borra: primero `Cancelar` en la UI o
`POST /api/jobs/:id/cancel`. Pausar durante `render` congela el grupo de procesos (Chrome +
Node) y durante `audio`/`encode` congela FFmpeg; el progreso no avanza mientras está pausado.

## La subida de un medio falla o se rechaza

- Duplicado: mismo SHA-256 que un medio existente → `409` con `mediaId`. No hace falta
  subirlo dos veces.
- Formatos válidos: imágenes `png jpg jpeg webp gif` (sin SVG) y vídeos
  `mp4 mov m4v webm`. Cualquier otro → `400`. Máximo 200 MB.
- La miniatura la genera FFmpeg un fotograma (`temp/media-<id>-thumb.jpg`); si falla, la
  subida devuelve `422` y limpia el temporal. Para vídeos muy raros sin fotograma al
  inicio, reconvierte a MP4 H.264 estándar antes de subirlo.
- Borrar un medio usado por un overlay devuelve `409` con el número de overlays; borra o
  reancla esos overlays primero.

## Un overlay aparece como huérfano

Es intencionado: nunca se borra solo. Razones posibles:
- `anchor_cut`: su rango de origen cae entero dentro de cortes activos. Desactiva el
  corte o edita el ancla del overlay (reanclar) para recuperarlo.
- `media_missing`: el medio ya no existe (por ejemplo al restaurar una versión antigua
  cuyo medio se borró).
- `anchor_missing`: el ancla no tiene rango válido o la transcripción ya no permite
  resolverla ni con el respaldo temporal.

Al re-transcribir se usan los índices de palabra actuales si solapan con el rango de
origen guardado; si no, se conserva el rango guardado. Tras guardar una transcripción se
refrescan los flags automáticamente.

## La preview no muestra un overlay pero el export sí (o al revés)

Ambos usan `buildExportProps()` y `VideoComposition`. Comprueba que:
1. el overlay no está huérfano y su ventana de salida no es `null`;
2. el medio existe y la ruta `/library/...` responde (en render el worker usa
   `http://127.0.0.1:3000/library/...`, así que el servidor debe seguir sirviendo durante
   el job);
3. el layout `split_top`/`split_bottom` espera al overlay en la mitad correspondiente y
   reencuadra el vídeo base en la otra; en `pip` la esquina por defecto es arriba a la
   derecha.

## La grabación del navegador falla al finalizar (`ffprobe` / duración)

- `MediaRecorder` escribe WebM «en vivo» sin duración en la cabecera y con timebase de
  1 ms. `RecordingsService.finish()` hace un remux `ffmpeg -c copy` para fijar la duración y
  normaliza el fps guardado a 30 si el sonda devuelve un valor absurdo (>120).
- Si el remux no arregla el archivo, el error `422` indica que ffprobe no lo reconoce;
  revisa `docker compose logs app` (aviso `grabación no válida según ffprobe`) y prueba a
  grabar de nuevo con Chrome/Chromium actualizado (`video/webm;codecs=vp9,opus`).
- El proxy filtra `fps=30,scale=-2:1280`; sin ese filtro un WebM con `r_frame_rate=1000`
  generaría un proxy de miles de fotogramas duplicados.

## Permisos de cámara o micrófono

- `getUserMedia` solo funciona en `http://127.0.0.1`/`localhost` o HTTPS. Abrir la app
  desde otra IP por HTTP muestra el aviso de contexto no seguro.
- Si el permiso está denegado, el navegador lo recuerda por origen: restablícelo desde el
  candado de la barra de direcciones. Cierra otras apps que estén usando la cámara si
  aparece «en uso por otra aplicación».
- Para verificar sin cámara real se puede usar Chrome con
  `--use-fake-device-for-media-stream --use-fake-ui-for-media-stream`.

## Un chunk de grabación falla o la sesión da 404

- Los chunks se envían en orden y el fallido queda al frente de la cola; pulsa
  **Reintentar** en la página Grabar. «Detener» se desactiva mientras haya un error de
  subida para no finalizar una grabación incompleta.
- Si el servidor se reinició, las sesiones viven en memoria y `/chunks`/`/finish`
  devuelven `404`: descarta y vuelve a grabar. `clean.ts` borra los `.part` de
  `temp/recordings` con más de 24 h.
- Límites: 64 MB por chunk y `MAX_UPLOAD_MB` en total (8 GB por defecto).

## Un marcador no se puede convertir en corte (400)

Los marcadores `note`/`highlight` son puntuales (sin `end_ms`). Para cortar desde uno
puntual hay que indicar el rango en el body
(`POST /api/projects/:id/markers/:markerId/cut` con `sourceInMs`/`sourceOutMs`); para los
`retake` grabados con `M` el rango ya viene incluido.

## IA: errores típicos y pistas

- **401/403 al probar un proveedor**: «Clave API incorrecta o ausente». Revisa la clave en
  Editar; OpenRouter la exige siempre. No se reintenta un 401.
- **Conexión rechazada / timeout** contra Ollama o llama.cpp: el servidor no escucha en
  `0.0.0.0` o el puerto no es el esperado. Desde el contenedor `app` el host se alcanza
  como `host.docker.internal`; los valores por defecto son `:11434` (Ollama) y `:8080`
  (llama.cpp).
- **Modelo no encontrado**: en Ollama descarga el modelo (`ollama pull <modelo>`); en
  proveedores remotos revisa el identificador exacto. Configura un «modelo por defecto»
  o escríbelo al generar.
- **JSON inválido tras el reintento**: el proveedor no sigue el esquema ni con
  instrucciones; prueba un modelo más capaz o sube `contextTokens`. La sugerencia no se
  guarda si no valida.
- **428 `confirm_internet_required`**: el proveedor tiene alcance 🔴 Internet y falta
  confirmar. Confirma en la UI (con opción de recordar el consentimiento por proveedor)
  o revoca el permiso desde la página IA. Las URLs `192.0.2.x` o dominios públicos se
  clasifican como Internet.
- **No se puede descifrar la clave**: falta `/data/db/secret.key` o no coincide con el
  que cifró la clave. Restaura el backup (incluye `db/secret.key`) o vuelve a
  introducir las claves API; no hay forma de recuperarlas sin ese fichero.

## IA: la respuesta tarda o hay que trocear la transcripción

Los proveedores locales tienen timeout configurable (por defecto 120 s). Las
transcripciones que no caben en `contextTokens` se parten en hasta 10 fragmentos y se
hacen varias llamadas; si no caben, sube `contextTokens` o usa un modelo con más
contexto. Los logs solo muestran ids, tipo, modelo, fragmentos y latencia: nunca el texto
ni la clave.

## F7: autoedición, composición avanzada y carpeta vigilada

- **Autoedición 422 «Transcribe el vídeo antes de activar subtítulos»**: la receta pide
  subtítulos (o va a exportar con subtítulos activos) y el vídeo no tiene transcripción
  con palabras. Transcribe primero o desactiva «Activar subtítulos».
- **Autoedición terminada pero sin versiones nuevas**: no había silencios ni muletillas
  que cortar (es intencionado: no se crean versiones vacías). Si el export falla al
  encolarse porque ya había uno activo, la edición ya aplicada sigue en el historial y
  se puede reintentar el export.
- **La transición fade no aparece**: la transición solo se nota en los bordes de cada
  tramo conservado; si todos los cortes están desactivados hay un único tramo y no hay
  borde interno. La barra/marca/gancho son capas de Remotion: si no se ven en render,
  revisa que el ajuste esté guardado (`PUT /api/projects/:id/output` incluye
  `advanced`) y que la imagen de la marca exista (borrar un medio usado como marca de
  agua devuelve 409).
- **Carpeta vigilada no importa un archivo**: comprueba que está activada en
  Automatizaciones, que la extensión es de vídeo admitida (mp4, mov, m4v, webm, mkv), que
  el archivo lleva al menos ~5–7 s sin cambiar (estabilidad) y que no estás viendo una
  fila `error` o `duplicate` en el historial. La app nunca borra ni mueve el archivo de
  `watch/`; si lo borras tú, el vídeo copiado sigue en la biblioteca. Si el servidor
  estaba reiniciando, el watcher se reanuda en `onReady` según el ajuste guardado y
  `watch_imports` evita reprocesar.
