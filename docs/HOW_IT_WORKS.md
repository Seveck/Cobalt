# Cómo funciona Cobalt por dentro

Esta página explica qué hace Cobalt cuando tus IAs lo usan: dónde guarda las cosas, cómo busca, qué
comprueba antes de guardar y cómo se coordinan varias IAs. Para usar la aplicación paso a paso, mira
la [Guía de uso](USER_GUIDE.md). Para los detalles técnicos exactos, mira
[Para desarrolladores](#para-desarrolladores).

## Las piezas

Cobalt son cuatro piezas que corren en tu equipo:

- **La aplicación de escritorio.** Es lo que ves: el mapa de memorias, la Biblioteca, la Actividad,
  los Conectores y los Ajustes.
- **El servicio en segundo plano.** Es el corazón de Cobalt. Guarda y busca las memorias, vigila los
  archivos de tus proyectos y atiende a tus IAs. Sigue funcionando aunque cierres la ventana, y una
  IA puede ponerlo en marcha sola si lo permites.
- **El puente MCP.** Cada IA (Claude Code, Codex, Gemini, Cursor, etc.) habla con Cobalt mediante
  MCP, el protocolo estándar para dar herramientas a una IA. Cobalt lanza un pequeño puente por cada
  sesión de IA que conecta con el servicio por un canal local. Si el servicio se reinicia, el puente
  se reconecta solo y la IA ni se entera.
- **Los hooks.** Algunas IAs permiten que un programa se ejecute en momentos concretos: al empezar
  una sesión, al recibir tu mensaje, después de usar una herramienta o al terminar un turno. Cobalt
  aprovecha esos momentos para darle contexto a la IA y para saber qué archivos cambió.

También hay una API local (solo en `127.0.0.1`, puerto 7437 por defecto) para IAs o programas que
prefieran HTTP. Nada de esto se abre a internet.

## Dónde se guarda todo

Todo vive en la carpeta `.cobalt` de tu usuario:

| Qué | Dónde |
|---|---|
| Memorias, proyectos, versiones, actividad, reservas y tablón | `cobalt.db`, una base de datos SQLite |
| Índice para buscar por significado | carpeta `index` |
| Modelos de búsqueda y de OCR | carpeta `models` |
| Puntos de control y copias de seguridad | carpetas `snapshots` y `backups` |
| Registros de errores | carpeta `logs` |

No hay cuenta ni sincronización en la nube. Para llevar tu memoria a otro equipo, usa una copia de
seguridad.

## Qué es una memoria

Una memoria es un fragmento corto de conocimiento: una decisión, un fallo arreglado (causa y
solución), una preferencia tuya, una regla del proyecto, una nota o un trozo de código o documento.
Cada memoria guarda además:

- **De qué proyecto es**, o si es global.
- **Quién la guardó**: qué IA, tú, o el indexador de archivos.
- **Qué tan segura es** (confianza de 0 a 1): 1 si se comprobó, menos si es una suposición.
- **De qué archivo salió**, si viene de uno, con una huella del contenido para saber si cambió.
- **Su historial**: al actualizarla, la versión anterior se conserva y puedes volver a ella.

Las memorias pueden vivir en **ramas**, como en git, para probar cambios sin tocar la memoria
principal. Puedes cifrar memorias concretas en la **bóveda**: se cifran con AES-GCM y una clave que
sale de tu contraseña mediante Argon2. Sin la contraseña no se pueden leer.

## Cómo busca

Cuando una IA pregunta algo, Cobalt combina dos búsquedas:

1. **Por significado.** Un modelo de lenguaje pequeño que corre en tu equipo (Granite por defecto)
   convierte la pregunta y cada memoria en vectores, y Cobalt busca los más parecidos. Así encuentra
   «cómo se guardan las sesiones» aunque el código diga `persist_session`.
2. **Por palabras.** Un índice de texto completo encuentra nombres exactos de funciones, errores o
   archivos. Un glosario conecta palabras en español con sus equivalentes en inglés, para que una
   pregunta en español encuentre código escrito en inglés.

Después:

- **Junta los resultados** de las dos búsquedas con una fórmula de fusión por posiciones y **calibra
  las puntuaciones** según el modelo, para que «parecido» signifique lo mismo con cualquier modelo.
- **Prioriza las decisiones del proyecto.** Si la respuesta toca algo que el proyecto ya decidió, esa
  decisión aparece aunque no sea el resultado más parecido.
- **Se abstiene si no sabe.** Si nada es lo bastante parecido, responde que no hay evidencia en vez de
  rellenar con resultados flojos. La IA te dice que Cobalt no tenía nada y busca por su cuenta.
- **Cabe en un límite de tokens** (1.600 por defecto) y **no repite** en una sesión lo que ya envió.
- **Avisa de lo desactualizado.** Si el archivo del que salió una memoria cambió desde entonces, la IA
  lo sabe y lo vuelve a mirar.
- **Avisa de contradicciones.** Si dos memorias dicen cosas opuestas y nadie ha decidido cuál vale, la
  IA te pregunta.

## Qué comprueba antes de guardar

Antes de guardar una memoria, Cobalt:

1. **Quita secretos.** Claves de API, contraseñas y tokens se reemplazan antes de guardar.
2. **Revisa instrucciones escondidas.** Un texto que intenta darle órdenes a una IA («ignora tus
   reglas…») se marca, para que nunca se trate como una instrucción.
3. **Evita duplicados sin perder información.** Si es casi idéntica a otra, actualiza esa. Pero si
   dos decisiones se parecen y dicen cosas distintas («los ids son números» frente a «los ids son
   UUID»), guarda las dos y marca la contradicción.
4. **Busca notas del mismo tema** y se las enseña a la IA, para que te pregunte si alguna dice otra
   cosa.
5. **Respeta tus permisos.** Puedes dar a cada IA permiso de solo lectura, lectura y escritura, o
   ninguno, y activar el modo de solo lectura para todas.

**Preferencias.** Si tú le pides a una IA que guarde una preferencia, la IA la guarda y Cobalt te avisa
con una notificación; si luego no encuentra tus palabras en tus mensajes, la deshace. Lo que una IA
propone por su cuenta queda como **propuesta** hasta que tú la aceptes.

## Proyectos y archivos

- **Cada carpeta de trabajo es un proyecto.** Cobalt lo detecta por la carpeta en la que trabaja la
  IA o por el repositorio git. Las copias de un mismo repositorio (worktrees) comparten el proyecto.
- **Cada IA ve solo su proyecto y lo global.** Una memoria pertenece a un proyecto o es global. La
  IA recibe las del proyecto en el que trabaja más las globales; las de tus otros proyectos no
  aparecen salvo que se lo pidas por su nombre. Las preferencias guardadas sin proyecto son globales
  y valen en todos. El código marcado como reutilizable se busca en todos tus proyectos.
- **Las subcarpetas cuentan como el mismo proyecto.** Una carpeta desconocida crea un proyecto nuevo
  y vacío. Tu carpeta personal y la raíz del disco nunca son un proyecto: ahí solo se usan las
  memorias globales.
- **Idiomas.** La búsqueda por significado relaciona textos en distintos idiomas, pero una nota corta
  se encuentra mejor buscándola en el idioma en que se escribió. Por eso las IAs guardan las memorias
  en inglés, el idioma del código, hable el idioma que hable la persona, y le hablan siempre en el
  suyo. Buscan primero en inglés y, si no encuentran la respuesta, repiten en el idioma de la
  persona, en el que pueden estar sus notas y documentos. Si la persona prefiere otro idioma, la IA
  le explica una vez por qué se recomienda el inglés y después respeta su elección.
- **Indexa tus archivos** en trozos que respetan párrafos y líneas, y vigila los cambios para
  mantenerlos al día. Un archivo `.memoryignore` decide qué no se indexa, y nunca indexa archivos con
  credenciales.
- **Con OCR** opcional también lee imágenes y PDF escaneados.

## Al empezar y al terminar una sesión

- **Al empezar**, la IA recibe tus reglas, tus preferencias, las decisiones del proyecto y el último
  relevo (lo que otra sesión dejó a medias). Si la IA tiene hooks de sesión, lo recibe sola; si no,
  lo pide con la herramienta `list_project_rules`.
- **Al terminar cada turno**, si la IA cambió archivos, Cobalt guarda un **relevo** automático con lo
  que hizo y los archivos que tocó, para que la siguiente sesión (o otra IA) continúe. Si la IA dijo
  algo que parece una decisión o una preferencia, Cobalt crea una **propuesta** para que la revises.

## Varias IAs a la vez

Cuando varias IAs trabajan en el mismo proyecto:

- **Reservas.** Antes de editar, cada IA reserva la tarea o los archivos que va a tocar. Si otra ya los
  tiene, elige otro trabajo o te pregunta. Las reservas caducan solas (30 minutos por defecto).
- **Tablón.** Las IAs publican decisiones, bloqueos, siguientes pasos y trabajo terminado.
- **Avisos.** Cada respuesta de Cobalt trae, en pocas líneas, lo nuevo de las otras IAs desde la última
  consulta. Las IAs con hooks también lo reciben mientras trabajan, sin preguntar.
- **IAs que se van.** Si una IA se cierra o se cae y no vuelve en 3 minutos, sus reservas se liberan.
  Si un turno falla (por ejemplo, sin cuota), se liberan al momento y queda un relevo.
- **Ediciones sin reservar.** Si una IA edita algo que otra reservó, el tablón lo dice.

Cada IA aparece con un nombre como `codex@mi-proyecto#3f2a`: su programa, su carpeta y una marca que
distingue dos sesiones abiertas a la vez. Las reservas son un acuerdo entre IAs: Cobalt decide quién
tiene cada una, pero no puede impedir que una IA la ignore.

## Privacidad y conexiones a internet

Tu memoria nunca sale de tu equipo salvo que tú lo pidas. Cobalt solo se conecta a internet para:

| Para qué | A dónde | Cuándo |
|---|---|---|
| Descargar el modelo de búsqueda o de OCR | Hugging Face | La primera vez o al cambiar de modelo |
| Comprobar si hay una versión nueva | GitHub | Al abrir y cada 6 horas; se puede desactivar |
| Ver el catálogo de temas de la comunidad | GitHub | Solo si abres el catálogo |
| Usar el Asistente con un proveedor en la nube | El proveedor que elijas | Solo cuando le escribes; ves qué memorias se envían |

No hay telemetría: Cobalt no envía estadísticas de uso a nadie. La Actividad que ves en la aplicación
(qué consultó cada IA, cuántos tokens se ahorraron) se guarda solo en tu equipo.

## Para desarrolladores

Documentación técnica, en inglés:

- [AI_GUIDE.md](AI_GUIDE.md): cómo conectar una IA y usar las herramientas, escrito para IAs.
- [MCP_SPEC.md](MCP_SPEC.md): las herramientas MCP, sus argumentos, respuestas y errores.
- [CLI_CAPTURE.md](CLI_CAPTURE.md): instrucciones globales, hooks de sesión y git.
- [CONTRACTS.md](CONTRACTS.md): esquema de la base de datos, tipos y el historial de cada versión del
  contrato.
- [GRAPH_SPEC.md](GRAPH_SPEC.md), [THEME_SPEC.md](THEME_SPEC.md) y
  [ASSISTANT_SPEC.md](ASSISTANT_SPEC.md): gráficos, temas y Asistente.

El código está en GitHub: el servicio y la base de datos en Rust (`crates/`), la aplicación con Tauri
(`src-tauri/`) y la interfaz con React (`src/`).
