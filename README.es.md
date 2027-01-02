# CoSight

[English](README.md) · [简体中文](README.zh-CN.md) · [日本語](README.ja.md) · **Español**

**Revisa vídeos fotograma a fotograma con tu agente de programación.** Pausa el vídeo, marca una zona y deja un comentario. CoSight vincula el comentario con el plano y el archivo de origen. Así, el agente puede hacer el cambio, responderte y mostrarte las diferencias entre las dos versiones.

![En el segundo 5,32, un comentario pide que se agrande el punto azul de la curva. La línea de tiempo muestra el plano y la narración correspondientes.](docs/review.png)

CoSight trabaja con vídeos creados como páginas web. La plantilla de React y Vite dibuja cada fotograma en función del tiempo de reproducción. Puedes revisar el borrador en el navegador con el audio sincronizado, comparar versiones y exportar el montaje aprobado a MP4. También puedes usar la línea de comandos sin agente.

## Inicio rápido

Instala Node.js 20.11 o una versión posterior y npm. El comando `cosight setup` descarga FFmpeg y Chromium.

Ejecuta estos comandos en el directorio donde quieras crear el proyecto.

```sh
npx cosight@latest init my-film
cd my-film
npm install
npx cosight setup
npx cosight doctor
npx cosight dev --detach
npx cosight check
npx cosight timeline
npx cosight review
```

Abre la URL que muestra el último comando, reproduce el vídeo de ejemplo de 12 segundos y consulta las marcas de narración en la línea de tiempo.

Añade `track: 'broll'` a un plano de `SHOTS` para agruparlo en la pista de B-roll sin cambiar el montaje.

El [paquete cosight](https://www.npmjs.com/package/cosight) incluye el comando `cosight` y su alias `vk`. Una vez instaladas las dependencias del proyecto, puedes usar `npx vk` en el directorio del proyecto.

## Edita material grabado

Si ya tienes grabaciones, tu agente puede cortarlas citando lo que se dice.

```sh
npx cosight@latest cut new my-cut --from ~/Movies/shoot
cd my-cut
npm install
npx vk cut text talk
npx vk cut place intro talk --from "primeras palabras" --to "últimas palabras"
npx vk cut render
```

Sustituye `talk` por un ID de la lista de importación. Los planos superpuestos, títulos y gráficos siguen unidos a sus palabras aunque cortes algo antes. Puedes deshacer cada edición. En macOS 26 la transcripción se hace en tu equipo. En otros sistemas, importa una transcripción. Por ahora funciona solo desde la línea de comandos. Consulta la [guía de edición (en inglés)](docs/cutting-footage.md).

## Prueba una revisión

1. Pausa el vídeo cerca del segundo 5,32. Pulsa **M**, escribe «Haz un poco más grande el punto azul» y pulsa **Intro**.
2. Ejecuta `npx vk notes`. El comentario identifica el plano `clock` y el componente `Clock` de `src/scenes/c1_page.tsx`.
3. Pide al agente que haga el cambio o modifica el radio del círculo de `r={16}` a `r={28}`. Comprueba el resultado con `npx vk check`.
4. Sustituye `ID` por el identificador del comentario, responde e inicia la siguiente ronda de revisión.

```sh
npx vk notes --resolve ID --as done --reply "He ampliado el punto azul"
npx vk review
npx vk diff
```

Abre el nuevo enlace y comprueba que los cambios se limiten al plano `clock` (el número 2). Cuando termines, detén la vista previa con `npx vk dev --stop`.

## Integración con agentes

Cualquier agente de programación puede seguir la [guía para agentes](docs/agent-guide.md) o las [instrucciones de la habilidad](SKILL.md). Para usar las integraciones opcionales que se describen a continuación, clona primero el [repositorio de CoSight](https://github.com/ObservedObserver/CoSight).

### Codex

Añade las [instrucciones de CoSight](adapters/codex/AGENTS.md) al archivo `AGENTS.md` del proyecto de vídeo. Conserva las instrucciones existentes.

### Claude Code

Ejecuta estos comandos desde la raíz del repositorio de CoSight. Conserva el directorio después de la instalación porque el catálogo local de complementos lo necesita.

```sh
claude plugin marketplace add "$PWD"
claude plugin install cosight@cosight-local
```

Abre una sesión nueva de Claude Code en el directorio del vídeo y ejecuta `/cosight:film`. Para usar el complemento en una sola sesión, ejecuta `claude --plugin-dir "/absolute/path/to/CoSight/adapters/claude-code"` desde el directorio del vídeo y sustituye la ruta del ejemplo por la ruta real.

## Proyectos existentes

Cuando hay una versión nueva, la página de revisión te avisa. Pulsa **Update now** o pide a tu agente que actualice. Si ya usas CoSight, consulta la [guía de actualización](docs/upgrading.md).

Ejecuta `npm install -D cosight`. Para guardar los comentarios en el proyecto, importa `videoKit` desde `cosight/vite` y añade `videoKit()` a la lista de complementos de Vite. El entorno de ejecución de React está disponible en `cosight/runtime`. Consulta la [especificación de la página](docs/page-contract.md), la [estructura del proyecto](docs/project-layout.md) y las [notas de diseño](docs/design-notes.md).

Si migras desde el paquete local `video-kit`, actualiza las rutas de importación y conserva `video-kit.json` y `.video-kit/`. Después de actualizar CoSight o mover el proyecto, reinicia Vite y genera un enlace nuevo con `npx vk review`. Para abrir varias vistas previas a la vez, asigna un puerto distinto a cada proyecto con `--port`.

## Desarrollo desde el código fuente

Estos comandos crean un proyecto de vídeo vinculado al repositorio local. Si ya existe el directorio `my-film`, elige otro nombre.

```sh
git clone https://github.com/ObservedObserver/CoSight.git
cd CoSight
npm ci
./vk setup
./vk init ../my-film
cd ../my-film
npm install
npx vk doctor
```

Ejecuta `npm test` en una copia limpia del repositorio de CoSight con las dependencias instaladas. Cuando termine, ejecuta `sh tests/test-install.sh` para probar la instalación mediante enlace local y desde un archivo comprimido. Para probar tu propio paquete, ejecuta `npm pack` y pasa `--kit file:/absolute/path/to/cosight-VERSION.tgz` a `./vk init` con la ruta real. Conserva el archivo para futuras instalaciones.

## Privacidad y comentarios

Limita la vista previa a localhost y abre únicamente proyectos de confianza. Una vez al día, CoSight consulta en npm cuál es la última versión. La consulta no incluye ningún dato de tus vídeos. Define `VK_NO_UPDATE_CHECK=1` para desactivarla. Guarda una copia de seguridad aparte de los comentarios y las grabaciones de `.video-kit/`. Al [informar de un problema](https://github.com/ObservedObserver/CoSight/issues), incluye el sistema operativo, la versión de Node.js, el agente utilizado y un ejemplo mínimo para reproducirlo. Elimina los archivos privados, las rutas locales y las credenciales antes de compartirlo.

## Licencia

[Apache License 2.0](LICENSE) · [Software de terceros](THIRD_PARTY.md)

Copyright 2026 CoSight contributors.
