# Guía de usuario de Cobalt

Cobalt guarda notas, decisiones y fragmentos de archivos en tu equipo. Cada elemento guardado es una memoria y aparece como un punto en el Mapa.

En el primer inicio Cobalt aparece en inglés: cambia el idioma con el selector de arriba a la derecha. Después revisa el tamaño de descarga y elige Aceptar e Instalar o Personalizar. Tu nombre es opcional. Al terminar se abre la guía Empieza con Cobalt: conecta tus IAs, compruébalo con un mensaje de prueba y guarda tu primera nota o carpeta.

## Mapa

### Explorar las memorias y mover la cámara

El mapa muestra tus memorias como puntos y permite acercarte a las que quieras leer.

Dónde: Mapa.

1. Arrastra para girar y usa la rueda para acercarte.
2. Pasa el cursor sobre un punto o haz clic para abrir el Detalles de la memoria.
3. Usa Pausar giro, Reanudar giro o Restablecer cámara. En Islas, usa Centrar vista.
4. Pulsa Mostrar conexiones para ver relaciones.

La leyenda de abajo a la derecha explica los colores que ves: cada categoría tiene el suyo (Código, Documentación, Nota…), y las memorias reutilizables y las Leyes Nucleares tienen color propio. Al abrir una memoria, el panel de disposiciones se pliega para dejar sitio al mapa y vuelve al cerrarla.

Límites: Movimiento reducido detiene el giro. El mapa requiere gráficos 3D. Tras 3 minutos sin usar Cobalt, el giro y las órbitas se detienen suavemente para ahorrar memoria, CPU y batería; vuelven al mover el ratón o pulsar una tecla.

Palabras clave: girar, zoom, mover cámara.

[Llévame ahí](cobalt://open/brain)

### Cambiar la forma del mapa

Una disposición cambia cómo se colocan los puntos en el espacio.

Dónde: Mapa → Disposiciones 3D.

1. Pulsa Expandir panel de disposiciones si hace falta.
2. Elige Galaxia, Cerebro, Red Neuronal, Islas o Espacio vectorial.
3. En Islas, elige Vectores o Tokens en Métrica de tamaño de clúster.

Espacio vectorial muestra tus notas como se verían en una base de datos vectorial real: cada punto es el vector de una nota, reducido a 3 dimensiones. Las notas con significado parecido quedan cerca. La tarjeta de arriba a la izquierda dice cuánta información conservan esas 3 dimensiones. Mientras se calcula la primera vez, sigues viendo el diseño anterior. Galaxia y Espacio vectorial se agrandan cuando tienes muchas notas, para que los puntos no se amontonen. Al cambiar de disposición, la cámara se ajusta sola para que la nueva forma llene la vista.

Límites: Personalizado requiere una forma del tema activo. Espacio vectorial necesita un modelo de búsqueda instalado y solo muestra notas con vector: oculta las cifradas, las archivadas y las versiones antiguas. Los temas que usaban Árbol o Proyectos ahora se muestran como Galaxia.

Palabras clave: diseño del mapa, galaxia, espacio vectorial, base vectorial.

[Llévame ahí](cobalt://open/brain)

### Filtrar y aislar puntos

Los filtros reducen lo que ves en el mapa para que puedas concentrarte en una parte.

Dónde: Mapa → Filtros.

1. Escribe en Filtrar vista previa… o abre Filtros.
2. Elige Carpetas, Categorías, Estado, Tipos o Solo Reutilizables.
3. Usa Shift+clic o Aislar (Solo). Para limpiar, pulsa Restablecer. Si un resultado está oculto, usa Quitar filtro y mostrar.

El mapa muestra solo las memorias actuales. Cuando una memoria se edita o su archivo se vuelve a indexar, la versión anterior se guarda en su Historial de versiones y deja de dibujarse; tampoco se dibujan las archivadas. Para verlas, activa Mostrar versiones antiguas y archivadas en Filtros, o elige el estado Reemplazado o Archivado.

Límites: Los filtros solo cambian lo visible. Sobre un punto, Shift+clic cambia la selección múltiple. Restablecer no apaga Mostrar versiones antiguas y archivadas.

Palabras clave: buscar puntos, solo una carpeta, ocultar memorias, versiones antiguas, reemplazado, archivado.

[Llévame ahí](cobalt://open/brain)

### Leer, editar y revisar versiones

Detalles de la memoria muestra primero su contenido y su archivo de origen. Lo demás (identificador, tokens, accesos, qué IAs la han usado, Gobernanza e Historial de versiones) está plegado en Más detalles; Cobalt recuerda si lo dejas abierto.

Dónde: Mapa → clic en una memoria → Detalles de la memoria.

1. Lee el Contenido. Para ver qué IAs la han usado, abre Más detalles.
2. Pulsa Editar, corrige el texto e indica el Motivo de la versión si quieres.
3. Pulsa Guardar versión. Consulta Más detalles → Historial de versiones.
4. En Más detalles → Gobernanza, ajusta Categoría, Certeza o Ley Nuclear.

La certeza indica qué tan segura estaba la IA de lo que guardó: 100 % si lo comprobó (lo vio en el código, en la documentación o se lo dijiste tú), menos si lo dedujo o aún no lo probó. Tus IAs la indican al guardar y te la dicen cuando te preguntan si guardar algo. Al pasar el cursor por una memoria, la certeza solo aparece, en color de aviso, si es menor del 100 %. Las memorias menos seguras bajan un poco en las búsquedas, y tus IAs las ven marcadas como no verificadas.

Límites: Solo lectura bloquea la edición. Una Ley Nuclear debe dejar de estar fijada antes de archivarla.

Palabras clave: modificar nota, corregir texto, historial, certeza, confianza, no verificado.

### Revisar el archivo original de una memoria

El inspector muestra de qué archivo proviene un fragmento y, cuando se conoce, su página o líneas.

Dónde: Mapa → Detalles de la memoria → Archivo de origen.

1. Lee la ruta y la página o líneas disponibles.
2. Usa Copiar ruta o Re-enlazar archivo si se movió.
3. Activa Vigilar cambios si quieres. Si ves El archivo cambió desde que se guardó, revisa el original.

Límites: La vigilancia actualiza fragmentos importados. Las notas manuales y de IA se conservan. Cuando una IA consulta tu memoria, Cobalt le avisa si el archivo de una nota cambió, se borró o no se pudo comprobar. Si la IA trabaja en otra copia del proyecto (un worktree de git), compara con su propia copia y le da la ruta de esa copia. Cada nota se compara con el archivo tal como estaba cuando se guardó: una nota nueva sobre un archivo que cambió no sale como desactualizada; solo las anteriores al cambio.

Palabras clave: fuente, documento original, página.

### Archivar, restaurar o eliminar una memoria

Puedes ocultar una memoria de las búsquedas o borrarla definitivamente.

Dónde: Mapa → clic en una memoria → Detalles de la memoria.

1. Revisa quién la usa y pulsa Archivar.
2. Para recuperarla, encuéntrala con Estado y pulsa Restaurar memoria.
3. Para borrarla, pulsa Eliminar y revisa Borrado permanente.
4. Escribe ELIMINAR y pulsa Eliminar permanentemente.

Límites: El borrado es irreversible en tu memoria actual. Los puntos anteriores pueden conservar copias.

Palabras clave: ocultar nota, desarchivar, recuperar memoria.

### Revisar duplicados y contradicciones

Limpiar memoria (Mapa → Más herramientas) encuentra memorias parecidas o afirmaciones que podrían contradecirse.

Dónde: Mapa → Más herramientas → Limpiar duplicados.

1. En Duplicados, usa Elegir principal y luego Fusionar … en principal.
2. En Contradicciones, elige Quedarme con A o Quedarme con B para archivar la otra. Si las dos sirven, pulsa Ambas son correctas.
3. Si quieres repetir la revisión, pulsa Reescanear duplicados y contradicciones.

Límites: La detección puede equivocarse. Solo lectura bloquea los cambios.

Palabras clave: limpiar memoria, limpiar duplicados, repetir, fusionar notas.

### Borrar todo lo que guardó una IA (por origen)

Muestra qué guardó cada IA o herramienta y permite borrarlo todo de una vez, por ejemplo datos de prueba o una IA que ya no usas.

Dónde: Mapa → Más herramientas → Limpiar duplicados → Por origen.

1. Mira la lista: cada origen muestra cuántas memorias y documentos guardó, y su fecha más reciente.
2. Pulsa Borrar todo en el origen que quieras quitar.
3. Lee el aviso y pulsa Sí, borrar.

Límites: El borrado es permanente, pero antes se guarda un punto de restauración para deshacerlo. Borra en todas las ramas. Los documentos que otras IAs también usan se conservan.

Palabras clave: borrar por origen, datos de prueba, borrar lo de una IA, limpiar todo, quitar memorias de Claude.

[Llévame ahí](cobalt://open/brain)

### Probar una búsqueda de memoria

El Depurador RAG muestra qué memorias encuentra Cobalt y cómo las ordena.

Dónde: Mapa → Más herramientas → Ver cómo busca.

1. Escribe una pregunta y elige el Ámbito.
2. Activa Incluir archivados o Expandir grafo (1 salto) si los necesitas.
3. Pulsa Buscar y revisa el orden y los puntajes.

Límites: Los pesos y el número de resultados solo afectan esta prueba.

Palabras clave: buscar todas las notas, búsqueda de prueba, por qué aparece.

### Guardar y recuperar un punto de control

Un punto de control guarda un estado anterior de tu memoria que puedes restaurar.

Dónde: Mapa → Más herramientas → Puntos de restauración.

1. Escribe una etiqueta y pulsa Crear snapshot.
2. Desliza el selector hasta el punto y revisa su fecha.
3. Pulsa Restaurar y Confirmar restauración, o Eliminar snapshot si quieres retirarlo.

Mover el selector solo elige el punto: el mapa no cambia hasta que pulsas Restaurar. Restaurar sustituye toda tu memoria por la de ese punto; antes, Cobalt guarda otro punto con el estado actual para que puedas deshacerlo.

Límites: Las memorias guardadas después de ese punto desaparecen al restaurar (siguen en el punto de seguridad). Los puntos de control son locales y se guardan comprimidos (ocupan cerca de un 70 % menos). Cobalt conserva los 10 más recientes y los de los últimos 30 días.

Palabras clave: viaje en el tiempo, deshacer borrado de carpeta, snapshot.

### Trabajar en una rama de memoria

Una rama permite probar cambios en una versión separada de tus memorias.

Dónde: Mapa → Más herramientas → Ramas de prueba. El selector de rama aparece arriba a la izquierda, y se queda visible mientras tengas más de una rama.

1. Escribe un nombre en el selector y pulsa Crear.
2. Elige una rama. Activa indica cuál se usa.
3. Usa Fusionar en rama padre para integrarla, o Descartar rama y ¿Descartar? para retirarla.

Límites: La rama activa determina qué memorias muestran el mapa y las búsquedas.

Palabras clave: rama de prueba, separar cambios, versión de trabajo.

### Ver qué consultan tus IAs en directo

El mapa ilumina las memorias que usan tus IAs y muestra actividad reciente.

Dónde: Mapa → Alternar historial reciente cuando hay actividad.

1. Observa los puntos iluminados cuando una IA consulta Cobalt.
2. Pulsa un elemento de Memorias consultadas o el aviso de puntos fuera de vista.
3. Usa Replay para repetir una actividad.

El recuadro de actividad se oculta solo 5 segundos después de la última consulta. Si pasas el ratón por encima o abres el historial, se queda abierto.

Límites: Los pulsos corresponden a consultas de IAs. Revisa los avisos de memorias desactualizadas.

Palabras clave: actividad en vivo, pulsos, luces.

[Llévame ahí](cobalt://open/brain)

## Biblioteca

### Añadir material reutilizable

La Biblioteca reutilizable reúne notas, plantillas y archivos que te sirven en más de un proyecto.

Dónde: Biblioteca → Añadir un archivo a tu Biblioteca reutilizable.

1. Elige el Proyecto de origen si quieres y pulsa Añadir archivo. También puedes soltarlo aquí.
2. Para una memoria previa, activa Marcar Reutilizable en Detalles de la memoria → Más detalles → Gobernanza.
3. Opcionalmente, escribe un Fragmento reutilizable y pulsa Guardar fragmento.

Límites: La búsqueda específica por las IAs requiere Buscar código reutilizable en Conectores.

Palabras clave: guardar plantilla, usar de nuevo, agregar a biblioteca.

[Llévame ahí](cobalt://open/library)

### Buscar y usar un elemento de la Biblioteca

La búsqueda encuentra material reutilizable y ofrece acciones para copiarlo o ubicarlo.

Dónde: Biblioteca → Biblioteca reutilizable.

1. Escribe una consulta y pulsa Buscar.
2. Filtra con Carpetas, Estado en disco o Tipos. Usa Restablecer para limpiar.
3. Pulsa Copiar fragmento, Copiar ruta o Ubicar en 3D.

Límites: Copiar ruta requiere un archivo vinculado. Solo fragmento ofrece el texto guardado.

Palabras clave: encontrar plantilla, buscar documento reutilizable, copiar texto.

[Llévame ahí](cobalt://open/library)

### Verificar, re-enlazar o retirar un elemento

Estas acciones permiten comprobar si un archivo sigue donde Cobalt lo recuerda o dejar de ofrecerlo en la Biblioteca.

Dónde: Biblioteca → tarjeta del elemento.

1. Pulsa Verificar archivo en disco. Lee el estado.
2. Si se movió, pulsa Re-enlazar archivo y elige su nueva ruta.
3. Pulsa Retirar para quitar la marca de reutilización.

Límites: Retirar conserva la memoria y el archivo.

Palabras clave: archivo desaparecido, actualizar ruta, reparar enlace.

[Llévame ahí](cobalt://open/library)

## Actividad: registro de llamadas

### Consultar el ahorro y la actividad por IA

Esta vista mide cuánto texto se evitó volver a enviar al consultar memorias. Los tokens son las unidades de texto que cuentan los modelos de IA.

Dónde: Actividad → Registro de llamadas → Ahorro y actividad.

1. Elige Histórico, Sesión, 7 días o 30 días.
2. Consulta Ratio de compresión, Ranking por cliente IA, Lecturas vs Reúso o Memorias más valiosas.
3. Para estimar dinero y tiempo, entra en Ajustes → Opciones avanzadas → Ahorro.

Límites: Cada archivo cuenta hasta 2.000 tokens y una vez cada 30 minutos por IA. Guardar aporta cero. Cada respuesta a tu IA cabe entera en su límite de tokens (por defecto 1.600). Cobalt no repite en una sesión lo que ya le envió; si la IA lo perdió al resumir su conversación, lo vuelve a pedir por su ID.

Palabras clave: ahorro de tokens, consumo, gasto.

[Llévame ahí](cobalt://open/telemetry)

### Revisar una consulta y repetirla en el mapa

El historial muestra qué pidió una IA y qué memorias recibió en una consulta registrada.

Dónde: Actividad → Registro de llamadas → Historial de consultas.

1. Busca por consulta o IA. Filtra con Todos los clientes y Todos los proyectos.
2. Abre un registro y lee los fragmentos disponibles.
3. Pulsa Replay en 3D para verlo en el mapa.

Límites: Por retención, algunos registros conservan cifras pero pierden los fragmentos.

Palabras clave: historial de IA, auditoría, reproducir consulta.

[Llévame ahí](cobalt://open/telemetry)

## Actividad: resumen

### Ver el calendario de actividad

El calendario muestra qué días usaron Cobalt tus asistentes y cuánta actividad se registró.

Dónde: Actividad → Resumen → Actividad anual.

1. Lee Hoy, Esta semana y Este año.
2. Usa Cambiar año para ver otro año disponible.
3. Pasa el cursor sobre un día o selecciónalo con el teclado.

Límites: Se necesita actividad registrada para llenar el calendario.

Palabras clave: calendario, mapa de calor, peticiones diarias.

[Llévame ahí](cobalt://open/stats)

### Consultar rachas, horarios y proyectos

Tu uso en detalle resume tus hábitos de uso de Cobalt.

Dónde: Actividad → Resumen → Tu uso en detalle.

1. Consulta Racha actual, Mejor racha y Día más activo.
2. Revisa La IA que más usa Cobalt, Proyecto más usado, Hora con más uso y Día favorito de la semana.
3. Para comparar acciones, mira Reparto por tipo.

Límites: Identifica la aplicación de IA. El proyecto necesita actividad asociada.

Palabras clave: racha de uso, día favorito, aplicación más usada.

[Llévame ahí](cobalt://open/stats)

## Actividad: agentes

### Ver qué hacen tus IAs en paralelo

Si varias IAs trabajan a la vez en el mismo proyecto, aquí ves qué tiene reservado cada una y lo que se dicen en su tablón compartido.

Dónde: Actividad → Agentes.

1. Coordinar agentes viene activado. Si lo apagaste, enciéndelo en Conectores → Herramientas opcionales y vuelve a conectar tus IAs.
2. En Reservas activas ves qué tarea o archivos tiene cada IA, en qué proyecto y cuánto le queda a la reserva antes de caducar.
3. En Tablón compartido ves sus decisiones, bloqueos, siguientes pasos y trabajo terminado, del más reciente al más antiguo.
4. Si una IA se cerró y dejó algo reservado, pulsa Liberar para que las demás puedan tomarlo. Normalmente no hace falta: Cobalt lo hace solo (mira abajo).

Lo que Cobalt hace solo, con cualquier IA (Claude, Codex, Gemini, Antigravity u otra conectada):
- **Avisa de lo que hacen las demás.** En cada respuesta de Cobalt, la IA recibe en pocas líneas lo nuevo desde su última consulta: notas del tablón, decisiones guardadas y reservas de las otras IAs. Las IAs con hooks de sesión además lo reciben mientras trabajan, sin tener que preguntar.
- **Libera las reservas de una IA que se fue.** Si una IA se cierra o se cae y no vuelve en 3 minutos, Cobalt libera sus reservas y lo dice en el tablón. Si Cobalt se reinicia, las IAs se reconectan y conservan sus reservas.
- **Reacciona si una IA se queda sin cuota o falla.** Claude Code, Codex y Antigravity avisan cuando un turno termina con error (por ejemplo, límite de uso): Cobalt libera sus reservas, lo anota en el tablón y deja un traspaso con los archivos que tocó para que otra IA continúe. Gemini CLI no avisa de esos errores: sus reservas caducan solas.
- **Detecta ediciones sin reservar.** Si una IA edita un archivo que otra tiene reservado, o edita sin reservar mientras otras IAs trabajan en el proyecto, Cobalt lo anota en el tablón y las demás IAs se enteran.

Codex pide confirmar una sola vez los hooks de Cobalt: escribe /hooks en Codex y márcalos como confiables. Mientras no lo hagas, Conectores → Captura automática te lo recuerda junto a Codex.

La vista se actualiza sola cada pocos segundos mientras está abierta. También puedes preguntarle al Asistente, por ejemplo «¿qué están haciendo mis IAs?» o «¿hay algún bloqueo en el tablón?». Solo puede leer las reservas y el tablón; no reserva ni escribe.

Límites: Cada IA se identifica por su programa y su copia del proyecto (por ejemplo, claude-code@mi-copia#3f2a; la marca final distingue dos sesiones abiertas a la vez). Las reservas son un acuerdo entre IAs: Cobalt no puede impedir que una IA las ignore. Las notas del tablón se guardan 14 días y la vista muestra las 50 más recientes. Con Solo lectura activo no puedes liberar reservas.

Palabras clave: agentes, IAs en paralelo, reservas, tablón, liberar reserva.

[Llévame ahí](cobalt://open/agents)

## Conectores

### Conectar o desconectar una IA

Cobalt puede añadir su conexión a un asistente compatible para que consulte tu memoria desde su propia aplicación.

Dónde: Conectores → Asistentes compatibles (1 clic).

1. Busca Claude Desktop, Claude Code, Cursor, Windsurf, Cline, Gemini CLI, Codex CLI o Antigravity.
2. Activa su interruptor y reinicia el asistente. Pídele que busque una nota guardada.
3. Desactiva el interruptor para retirar la conexión.

El interruptor lo deja todo listo en un paso: la conexión y, si esa IA lo admite, las instrucciones de uso de Cobalt y la actividad con relevos de sesión. Al desactivarlo se quita todo.

También puedes pedírselo a la propia IA: dile «conéctate a Cobalt». La IA ejecuta `cobalt --connect <nombre de la IA>`, que hace lo mismo que el interruptor. Si una IA se conecta por su cuenta y solo añade la conexión, Cobalt completa el resto la primera vez que se conecta y te avisa con una notificación.

Límites: Cobalt respalda la configuración y protege archivos inválidos. Usa MCP Doctor si falla. Cobalt solo completa una IA una vez y solo si no tiene nada activado; lo que tú desactives en Conectores se queda desactivado. Los cambios se aplican la próxima vez que abras la IA.

Palabras clave: conectar Claude, Codex, Gemini, conéctate a Cobalt, --connect.

[Llévame ahí](cobalt://open/connectors)

### Configurar una conexión manual

Esta opción muestra el bloque de configuración y la ubicación donde debe ir.

Dónde: Conectores → Configuración manual.

1. Elige un asistente.
2. Usa Copiar ruta y Copiar bloque.
3. Sigue la indicación del formato, guarda y reinicia la IA.

Límites: La ruta y el bloque dependen del asistente y de tu instalación.

Palabras clave: configuración manual, copiar bloque, ruta de configuración.

[Llévame ahí](cobalt://open/connectors)

### Elegir qué puede hacer cada IA

Los permisos por aplicación controlan quién puede leer o cambiar tu memoria.

Dónde: Conectores → Asistentes compatibles (1 clic) o Otras IAs detectadas.

1. Busca la app y abre Acceso.
2. Elige Lectura y escritura, Solo lectura o Sin acceso.
3. Comprueba el aviso.

Una IA puede conectarse con varios nombres (Codex, por ejemplo, también aparece como codex-mcp-client). El permiso que eliges en su tarjeta se aplica a todos ellos, y Cobalt la muestra una sola vez.

Límites: El modo global Solo lectura prevalece sobre el permiso de escritura. Cobalt reconoce cada IA por el nombre que ella misma envía, así que estos permisos ordenan el trabajo de IAs de confianza; no protegen contra un programa malicioso que ya se ejecuta en tu equipo.

Palabras clave: permisos, bloquear IA, quitar acceso.

[Llévame ahí](cobalt://open/connectors)

### Activar herramientas opcionales

Puedes elegir qué tareas adicionales estarán disponibles para tus IAs conectadas.

Dónde: Conectores → Herramientas para tus IAs.

1. Revisa Herramientas esenciales.
2. En Herramientas opcionales, elige Buscar código reutilizable, Archivar memorias, Crear temas, Organizar en carpetas, Crear gráficos o Coordinar agentes.
3. Vuelve a conectar la IA.

Límites: Archivar por IA requiere tu permiso. Identifica archivos y destinos si le pides un traslado.

Coordinar agentes sirve si pones a trabajar dos o más IAs a la vez en el mismo proyecto, por ejemplo cada una en su propia copia (worktree de git). Antes de tocar algo, cada IA reserva la tarea o los archivos; si otra ya los tiene reservados, elige otro trabajo o te avisa. Las reservas caducan solas (30 minutos por defecto, como máximo 4 horas). Además comparten un tablón con decisiones, bloqueos, siguientes pasos y trabajo terminado, y cada IA lee solo lo nuevo desde su última consulta. Es un acuerdo entre IAs: Cobalt decide quién tiene cada reserva, pero no puede impedir que una IA la ignore.

Palabras clave: activar herramienta, crear gráfico con IA, generar tema, coordinar agentes, IAs en paralelo, reservar archivos.

### Decidir si las IA pueden guardar preferencias

Una preferencia («usa siempre pnpm», «respóndeme en español») les llega a todas tus IA en todos tus proyectos, así que Cobalt distingue dos casos:

- **Tú se lo pides** («guarda que quiero el código en inglés», o «sí» cuando la IA te pregunta si la guarda): la IA la guarda al momento, con tus palabras, y te sale un aviso del sistema. Queda en Propuestas → Aceptadas, donde puedes pulsar Deshacer. Al terminar su turno, Cobalt comprueba que tus mensajes contienen esas palabras; si no aparecen, la preferencia deja de aplicarse, vuelve a Pendientes y te avisa.
- **La IA la sugiere por su cuenta**: va a tu bandeja de Propuestas y solo se aplica si la aceptas.

Las IA tampoco pueden cambiar tus preferencias ni moverlas a otra carpeta.

Dónde: Conectores → Herramientas para tus IAs → Preferencias guardadas por IA.

1. Por defecto está en modo protegido (recomendado).
2. Para que las IA guarden preferencias sin tu revisión, pulsa Permitir que las IA guarden preferencias…
3. Lee la advertencia: las preferencias les llegan a todas tus IA en todos tus proyectos, y un texto malicioso que una IA lea (repositorio clonado, archivo descargado, página web) podría convertirse en una «preferencia tuya» y hacer que tus IA ejecuten comandos dañinos o filtren datos.
4. Marca que aceptas la responsabilidad, escribe ACEPTO y pulsa Activar bajo mi responsabilidad.
5. Para volver a la protección, pulsa Volver a modo protegido.

Límites: Si lo activas, lo haces bajo tu responsabilidad: Cobalt y su autor no responden por los daños que se deriven. Aunque esté activo, Cobalt sigue reteniendo los textos con forma de orden y marcando lo que no son reglas como información.

Palabras clave: preferencias de IA, inyección de instrucciones, seguridad, bandeja de propuestas.

[Llévame ahí](cobalt://open/connectors/ai_tools)

### Medir el contexto fijo de una sesión

El informe estima cuánto espacio ocupan las instrucciones y las herramientas de Cobalt al comenzar.

Dónde: Conectores → Contexto fijo por sesión.

1. Elige el Proyecto medido.
2. Compara Tokens de herramientas, Tokens del contexto inicial y Total.
3. En Herramientas para tus IAs, desactiva lo que no uses.

Límites: Mide lo que anuncia Cobalt. El inicio automático y el permiso de lectura determinan el contexto inicial.

Palabras clave: contexto de inicio, coste fijo, tokens de reglas.

[Llévame ahí](cobalt://open/connectors)

### Activar instrucciones, actividad y relevos de sesión

Captura automática puede mantener Cobalt al día mientras trabajas con un asistente compatible.

Dónde: Conectores → Captura automática.

1. Activa la IA en Instrucciones globales para tus IAs.
2. Actívala en Actividad en vivo y relevos de sesión si lo necesitas.
3. En Cambios guardados por proyecto (Git), activa el proyecto que quieras registrar.
4. Pulsa el indicador de estado de la cabecera (junto al nombre de la pantalla) y usa Ver actividad reciente para consultar los eventos recibidos.
5. Desactiva cada interruptor para retirar su integración.

Con las instrucciones globales, la IA te pregunta antes de guardar algo en Cobalt y te muestra lo que guardaría. Si dices que sí, lo guarda (y abre Cobalt en segundo plano si está cerrado). Si dices que no, no guarda nada. Las instrucciones se actualizan solas cuando Cobalt se actualiza.

Las instrucciones también le enseñan a la IA las buenas prácticas de Cobalt. Guarda las memorias en inglés, hables el idioma que hables, porque el código está en inglés y una nota se encuentra mejor cuando se busca en su mismo idioma; los nombres de funciones, rutas, mensajes de error y tus palabras textuales no se traducen. Te habla siempre en tu idioma, también al enseñarte lo que guardaría. Busca primero en inglés con palabras concretas y, si no encuentra la respuesta, repite una vez en tu idioma (tus notas y documentos pueden estar en él) antes de leer archivos. Cada memoria debe entenderse sola; nunca guarda registros, archivos enteros, claves ni cosas temporales, y si una decisión cambia, actualiza la anterior en vez de guardar otra. Si prefieres hacer algo de otra forma, por ejemplo guardar en español, la IA te explica una vez por qué se recomienda así y después lo hace como tú digas, y te ofrece guardar tu elección como preferencia. La primera vez, la IA te recomienda escribir el código en inglés para que Cobalt lo encuentre mejor; si aceptas, escribe el código nuevo en inglés aunque le hables en español (no traduce ni renombra el que ya existe, salvo que se lo pidas), y te ofrece guardar tu respuesta para no volver a preguntar.

Límites: Codex CLI envía relevos al fin de turno. Claude Code, Gemini CLI y Antigravity también admiten eventos de inicio. Solo lectura pausa las escrituras capturadas.

Palabras clave: guardar automáticamente, preguntar antes de guardar, hooks, enganchar CLI.

[Llévame ahí](cobalt://open/connectors)

### Diagnosticar una conexión

MCP Doctor comprueba si el servicio local, la base de datos, el modelo de búsqueda, la bóveda y los conectores responden.

Dónde: Conectores → MCP Doctor.

1. Pulsa Ejecutar diagnóstico.
2. Lee los resultados y usa Reparar si aparece.
3. En Otros sistemas de memoria, pulsa Desactivar junto a la entrada deseada si está disponible.
4. Repite el diagnóstico.

Límites: Algunas reparaciones son manuales. Cobalt respalda la configuración al desactivar otro sistema.

Palabras clave: mi IA no conecta, reparar MCP, diagnóstico.

[Llévame ahí](cobalt://open/connectors)

### Ajustar conexiones y búsqueda avanzadas

El Modo Pro permite cambiar el motor de búsqueda, ajustar resultados y configurar integraciones propias.

Dónde: Conectores → Modo Pro.

1. Activa Modo Pro.
2. En API REST local y Swagger, ajusta MCP HTTP, API REST o Puerto. Usa Abrir Swagger UI para ver la documentación.
3. En Cambio de motor y modelo en caliente, elige motor y modelo. Pulsa Cambiar motor y re-indexar.
4. Para cambiar búsquedas, usa Guardar umbrales. Para instrucciones, usa Guardar descripciones o Restaurar original.

Límites: El servicio escucha en este equipo. MCP por HTTP pide una clave: pulsa Copiar clave junto a la dirección HTTP y configúrala en tu IA como `Authorization: Bearer <clave>`. Si el cambio de motor falla, se revierte. Las credenciales para Qdrant remoto y Chroma están pendientes.

Palabras clave: API local, Swagger, puerto.

[Llévame ahí](cobalt://open/connectors)

## Ajustes: datos y herramientas

### Carpetas y proyectos — crear, editar o archivar

Esta pestaña reúne las carpetas de Cobalt y los proyectos vinculados a archivos de tu equipo.

Dónde: Ajustes → Datos y herramientas → Carpetas y proyectos.

1. En Crear carpeta o proyecto, indica Nombre y Color.
2. Usa Elegir carpeta del proyecto si quieres vincular una ruta. Pulsa Crear.
3. Edita o archiva desde la fila. Usa Mostrar archivados para restaurar.

Límites: Puedes crear carpetas sin ruta. Los nombres existentes se pueden reutilizar.

Palabras clave: crear proyecto, carpeta de notas, cambiar color.

[Llévame ahí](cobalt://open/tools/projects)

### Carpetas y proyectos — vigilar archivos

La vigilancia mantiene al día los fragmentos de archivos vinculados a un proyecto.

Dónde: Ajustes → Datos y herramientas → Carpetas y proyectos → Tus carpetas y proyectos.

1. Vincula una carpeta en disco al proyecto.
2. En su fila, activa Vigilar este proyecto.
3. Revisa las actualizaciones en Actividad de importación.

Límites: Al borrar un archivo, sus fragmentos se archivan. Las notas de usuarios e IAs se conservan. Cobalt procesa los cambios con prioridad baja y va más despacio mientras el equipo está ocupado; las búsquedas y lo que guardas mantienen la prioridad normal. En Windows y macOS tus programas (por ejemplo, una compilación) reciben la CPU primero. La mayoría de escritorios Linux reparten antes la CPU entre aplicaciones, así que allí un programa abierto desde otra aplicación o terminal la sigue compartiendo con Cobalt.

Palabras clave: seguir cambios, sincronizar carpetas, actualizaciones en segundo plano, uso de CPU, equipo lento.

[Llévame ahí](cobalt://open/tools/projects)


### Carpetas y proyectos — qué memorias ve cada IA

Cada memoria pertenece a un proyecto o es global. Así, lo que decides en un proyecto no se mezcla con otro.

Dónde: Ajustes → Datos y herramientas → Carpetas y proyectos.

1. Trabaja con tu IA dentro de la carpeta del proyecto. Cobalt lo reconoce por la carpeta o por su repositorio git; las subcarpetas cuentan como el mismo proyecto.
2. La IA recibe las memorias de ese proyecto y las globales. Las de tus otros proyectos no aparecen.
3. Si quieres que consulte otro proyecto, pídeselo por su nombre.

Límites: Una carpeta que Cobalt no conoce crea un proyecto nuevo y vacío. Tu carpeta personal y la raíz del disco nunca son un proyecto: ahí la IA solo usa las memorias globales. Las preferencias guardadas sin proyecto son globales y valen en todos tus proyectos. El código marcado como reutilizable se busca en todos tus proyectos. Para que un proyecto sea independiente, no lo crees dentro de la carpeta de otro.

Palabras clave: memorias de otro proyecto, globales, separar proyectos, mezclar decisiones, proyecto nuevo, subcarpeta.

[Llévame ahí](cobalt://open/tools/projects)

### Puente Web AI — llevar contexto al navegador

Cobalt prepara un texto con reglas y memorias relevantes para pegarlo en el chat web que uses.

Dónde: Ajustes → Datos y herramientas → Puente Web AI → Llevar contexto a tu IA web.

1. Describe tu consulta y elige un proyecto o Todos los proyectos.
2. Ajusta Máx. tokens y pulsa Generar contexto.
3. Revisa el texto. Pulsa Copiar para IA Web y pégalo en el chat web.

Límites: Admite de 200 a 16.000 tokens. El pegado comparte el texto con la otra IA.

Palabras clave: ChatGPT en navegador, Claude web, Gemini web.

[Llévame ahí](cobalt://open/tools/web_bridge)

### Puente Web AI — traer de vuelta una conversación

Cobalt busca decisiones, arreglos y preferencias en un texto que pegues para que puedas decidir qué guardar.

Dónde: Ajustes → Datos y herramientas → Puente Web AI → Traer de vuelta.

1. Pega la conversación o el resumen.
2. Elige Carpeta de destino y, si quieres, De qué IA viene (opcional).
3. Pulsa Buscar propuestas y Abrir bandeja de propuestas.

Límites: Las propuestas requieren aprobación. Solo lectura bloquea su creación por esta vía.

Palabras clave: pegar respuesta de ChatGPT, guardar decisiones de un chat, traer conversación.

[Llévame ahí](cobalt://open/tools/web_bridge)

### Importador — añadir archivos y carpetas

Cobalt lee el contenido compatible y guarda fragmentos que puedes encontrar después.

Dónde: Ajustes → Datos y herramientas → Importador → Importar archivos y carpetas.

1. Usa Añadir archivos o Añadir carpeta y elige destino.
2. Puedes activar Vigilar cambios, Marcar como reutilizable o Extraer texto (OCR).
3. Pulsa Importar seleccionados. Si soltaste los archivos, elige destino y pulsa Guardar aquí.

Para guardarlos en una carpeta nueva al soltarlos, pulsa + Nueva carpeta, escribe el nombre y pulsa Guardar aquí: la carpeta se crea y se usa sin pulsar Crear. El nombre admite letras, números, espacios y - _ . ( ) & + # , ' (hasta 60 caracteres). Si lo dejas vacío, Cobalt propone el nombre de lo que arrastraste: elige Dejarlo así o Cambiar nombre.
4. Lee el Reporte de importación.

Al añadir una carpeta, para no llenar tu memoria de ruido se omiten: los archivos excluidos y los binarios; los datos, los registros y el código de lenguajes que Cobalt no reconoce por su nombre (CSV, JSON, SQL, logs, C, Go, Kotlin…) de más de 2 MB; los textos y el resto del código de más de 4 MB; el texto generado (minificado o con las mismas líneas repetidas); y los PDF cuyo texto pase de 4 MB. Los PDF se leen aunque pesen mucho por sus imágenes. En el reporte, Importar igualmente añade un archivo omitido por tamaño o por parecer generado; después se mantiene al día aunque la carpeta se vuelva a revisar. Si un archivo de una carpeta vigilada crece hasta pasar esos límites, Cobalt archiva sus fragmentos; impórtalo por separado si quieres que siga al día.

Límites: Un archivo añadido por separado puede pesar hasta 124 MB. Los escaneos y las imágenes necesitan OCR.

Palabras clave: importar notas, subir PDF, soltar archivos, archivo omitido, demasiado grande, importar igualmente.

[Llévame ahí](cobalt://open/tools/importer)

### Importador — recuperar chats exportados y notas antiguas

Puedes traer exportaciones compatibles de otras IAs y carpetas de notas Markdown.

Dónde: Ajustes → Datos y herramientas → Importador → Importar desde otras IAs y carpetas de notas.

1. En Formato de origen, elige Exportación de ChatGPT (conversations.json), Exportación de Claude (JSON), una Carpeta de notas Markdown (.md), Reglas de Cursor (.cursorrules) o Guía CLAUDE.md.
2. Elige Proyecto destino. Pulsa Explorar para seleccionar el origen.
3. Pulsa Importar.

Límites: Funciona con archivos previos. Para Obsidian o Notion, usa una carpeta exportada en Markdown.

Palabras clave: importar conversaciones, historial ChatGPT, historial Claude.

[Llévame ahí](cobalt://open/tools/importer)

### Importador — pausar, cancelar y revisar resultados

La barra de importación muestra trabajos activos, pausados y terminados desde distintas pantallas.

Dónde: indicador de estado de la cabecera → barra Actividad de importación.

El indicador de estado resume en una línea lo que pasa: Al día, Actualizando tu memoria, Importando archivos, Indexación en pausa o qué IA está trabajando. Púlsalo para ver u ocultar los detalles (indexación y actividad en vivo de tus IAs). Las importaciones que inicias tú se muestran siempre.

1. Pulsa Ver detalles de importación.
2. Usa Pausar, Reanudar o Cancelar según el trabajo.
3. Para las actualizaciones automáticas, usa Pausar indexación o Reanudar.
4. Usa Ver reporte para ver omisiones y errores.

Límites: Cancelar o pausar conserva lo guardado. Reanudar omite lo que sigue igual.

Palabras clave: proceso atascado, cancelar importación, pausa.

### Cápsulas — compartir o incorporar memorias

Una cápsula es un archivo portátil de memorias para compartir un proyecto o llevarlo a otra instalación de Cobalt.

Dónde: Ajustes → Datos y herramientas → Cápsulas.

1. En Qué incluir, elige el proyecto que quieres compartir.
2. Pulsa Exportar cápsula y elige dónde guardarla.
3. Para incorporarla, pulsa Elegir archivo .cbrain y revisa el Resumen de importación.

Límites: Omite memorias de la bóveda. Todos los proyectos exporta solo General en esta versión. Para una copia con contraseña, usa Respaldo.

Palabras clave: compartir proyecto, exportar tema de estudio, .cbrain, cápsula.

[Llévame ahí](cobalt://open/tools/capsules)

### Respaldo — guardar una copia o cambiar de equipo

El respaldo reúne memorias, proyectos y ramas en un archivo portátil.

Dónde: Ajustes → Datos y herramientas → Respaldo.

1. Para proteger el archivo, escribe una Contraseña de cifrado (opcional).
2. Decide si quieres Incluir historial de actividad y telemetría y pulsa Crear respaldo.
3. Para abrir la copia, indica su contraseña si tiene y pulsa Restaurar .cobalt-backup.
4. Si aparece una Rama de revisión, ábrela para revisar conflictos.

Límites: Omite puntos de control, memorias cifradas y archivos originales. La restauración puede recalcular el índice.

Palabras clave: copia de seguridad, migrar, pasar a otro computador.

[Llévame ahí](cobalt://open/tools/backup)

## Ajustes: temas

### Aplicar un tema incluido

Los temas cambian la apariencia de la aplicación, del mapa 3D o de ambos.

Dónde: Ajustes → Temas → Incluidos con Cobalt.

1. Elige entre Cobalt Minimal, Grafito, Porcelana, Abisal y Niebla.
2. Revisa Toda la app o Solo el mapa y pulsa Aplicar.

Límites: Los temas incluidos se aplican sin descarga.

Palabras clave: modo oscuro, tema claro, cambiar colores.

[Llévame ahí](cobalt://open/store)

### Personalizar un tema propio

El Editor de temas muestra los cambios a medida que eliges colores y tamaños.

Dónde: Ajustes → Temas → Personalizar o Ajustes → Apariencia → Personalizar tema.

1. Ajusta Modo, Acento, Tono de base, Color de base y Contraste.
2. Cambia Densidad, Esquinas, Tamaño de interfaz y Colores del mapa.
3. Pulsa Guardar como tema, escribe un nombre y pulsa Guardar tema.
4. Para revertir la vista previa, usa Restablecer o Descartar.

Límites: El tamaño es local. Usa un nombre propio para guardar una variante de un tema integrado.

Palabras clave: crear tema, aumentar letra, color personalizado.

[Llévame ahí](cobalt://open/store)

### Instalar, exportar o retirar un tema

Puedes guardar un tema en un archivo y llevarlo a otro Cobalt.

Dónde: Ajustes → Temas → Instalar desde archivo o Mis temas.

1. Pulsa Instalar desde archivo o suelta un archivo .cobalt-theme en Ajustes → Temas.
2. En Mis temas, usa Aplicar, Editar, Exportar o Eliminar.

Límites: El paquete se valida. Si falla al aplicar, vuelve Cobalt Minimal.

Palabras clave: instalar tema descargado, compartir colores, exportar tema.

[Llévame ahí](cobalt://open/store)

### Pedirle un tema a una IA

Una IA conectada puede preparar un tema a partir de la descripción que le des.

Dónde: Conectores → Herramientas para tus IAs → Crear temas y Ajustes → Temas → Mis temas.

1. Activa Crear temas y vuelve a conectar la IA.
2. Describe el aspecto que quieres.
3. En Mis temas, usa Aplicar, Editar o Exportar.

Límites: El tema se aplica al instante solo si lo pides.

Palabras clave: diseñar tema con IA, paleta, crear apariencia.

[Llévame ahí](cobalt://open/connectors/ai_tools)

### Explorar el catálogo de la comunidad

La tienda muestra los temas que devuelve el catálogo y cuánto ocupan.

Dónde: Ajustes → Temas → Catálogo de la comunidad.

1. Usa Buscar temas… si el catálogo ofrece resultados.
2. Revisa Descarga, Descomprimido y compatibilidad.
3. Pulsa Instalar y aplica el tema.

Límites: Explorar no instala. La publicación y firma están planificadas.

Palabras clave: comunidad, catálogo vacío, temas en línea.

[Llévame ahí](cobalt://open/store)

## Ajustes

Arriba están los ajustes que más se usan: General, Apariencia, Captura automática y Asistente. Al final, Opciones avanzadas agrupa Ahorro, Perfil de hardware y motor, Texto en imágenes (OCR), Hardware detectado, Espacio en disco y Desinstalar Cobalt; pulsa para desplegarlas. Cobalt recuerda si las dejaste abiertas.

### Decidir si las IAs pueden abrir Cobalt en segundo plano

Cuando una IA (Claude Code, Codex…) necesita tu memoria y Cobalt está cerrado, puede abrirlo sin ventana; solo verás el icono en la bandeja. Por eso Cobalt puede volver a aparecer aunque lo hayas cerrado.

Dónde: Ajustes → General → Permitir que las IAs abran Cobalt en segundo plano.

1. Déjalo activado para que tus IAs tengan memoria siempre. Cobalt se cierra solo tras 15 minutos sin uso si lo abrió una IA y no tienes la ventana abierta.
2. Desactívalo si prefieres que solo funcione mientras tú lo tienes abierto.

Límites: Con la opción desactivada, una IA que intente usar la memoria con Cobalt cerrado recibe un aviso para que lo abras. El cierre automático no ocurre mientras haya una IA conectada o se esté indexando algo.

Palabras clave: se abre solo, segundo plano, bandeja, cerrar Cobalt, inicio automático.

[Llévame ahí](cobalt://open/settings)

### Cambiar el nombre y el idioma

El nombre personaliza el saludo y el idioma cambia los rótulos de la aplicación.

Dónde: Ajustes → General.

1. Escribe Tu nombre y pulsa Guardar. Puedes dejarlo vacío.
2. Elige Idioma de la interfaz.

Límites: La app ofrece español e inglés; empieza en inglés hasta que eliges otro idioma. Tus notas conservan su idioma.

Palabras clave: español, inglés, nombre.

[Llévame ahí](cobalt://open/settings)

### Ajustar el tamaño y el movimiento

Puedes agrandar los controles y reducir el movimiento y los efectos visuales.

Dónde: Ajustes → Apariencia.

1. Elige Pequeño, Normal o Grande en Tamaño de interfaz.
2. Usa Movimiento reducido o Desactivar shaders de temas para reducir efectos.
3. Pulsa Personalizar para cambiar colores y contraste.

Límites: El tamaño y los efectos se ajustan en este equipo.

Palabras clave: letra grande, mareo, animaciones.

[Llévame ahí](cobalt://open/settings)

### Controlar la captura y la actualización

Estos interruptores deciden qué puede registrar y actualizar Cobalt en segundo plano.

Dónde: Ajustes → Captura automática.

1. Usa Vigilar proyectos automáticamente o Pausar indexación.
2. Elige Contexto al iniciar sesión, Resúmenes automáticos entre sesiones o Proponer memorias.
3. Activa Registrar cambios confirmados (Git) si usas esa captura.

Límites: Las funciones de sesión requieren activar la captura en Conectores.

Palabras clave: dejar de vigilar, pausa global, contexto de inicio.

[Llévame ahí](cobalt://open/settings)

### Instalar OCR para imágenes y PDF escaneados

El OCR lee texto dentro de imágenes y documentos escaneados en tu equipo.

Dónde: Ajustes → Opciones avanzadas → Texto en imágenes (OCR).

1. Pulsa Instalar en PaddleOCR u ocrs.
2. Pulsa Usar este si quieres seleccionarlo y comprueba que diga En uso.
3. En Importador, activa Extraer texto (OCR).
4. Usa Eliminar en el motor que ya no necesites si está disponible.

Límites: PaddleOCR lee tildes y ñ. ocrs usa letras básicas. Verifica nombres y números en el original.

Palabras clave: leer foto, texto de captura, PDF escaneado.

[Llévame ahí](cobalt://open/settings/ocr)

### Estimar el ahorro en dinero y tiempo

Cobalt convierte los tokens ahorrados en estimaciones que puedes adaptar a tus IAs.

Dónde: Ajustes → Opciones avanzadas → Ahorro.

1. Indica Precio global (USD / 1M tokens) y Velocidad de referencia (tokens / segundo).
2. Si quieres, indica un Precio por IA (opcional).
3. Pulsa Guardar ahorro.

Límites: El precio admite cero. La velocidad debe ser positiva. Los resultados son estimaciones.

Palabras clave: cuánto dinero ahorré, dólares, costo por modelo.

[Llévame ahí](cobalt://open/settings/savings)

### Cambiar el perfil o el modelo de búsqueda

El perfil adapta Cobalt a tu equipo. El modelo de búsqueda ayuda a encontrar textos con un significado parecido.

Dónde: Ajustes → Opciones avanzadas → Perfil de hardware y motor.

1. Elige Eco, Balanceado o Ultra. Revisa motor, modelo y descarga.
2. Pulsa Guardar preferencias o Instalar y aplicar motor.
3. Para repetir la detección, usa Abrir onboarding. Para ver la versión, abre Ayuda (botón ?) → Acerca de.

Límites: Cambiar de modelo con memorias recalcula el índice. Los modelos solo en inglés requieren Modo Pro.

Palabras clave: poca RAM, perfil Eco, reinstalar motor.

[Llévame ahí](cobalt://open/settings)

### Pasar al nuevo modelo de búsqueda (Granite)

Las instalaciones nuevas usan Granite, un modelo de búsqueda que acierta algo más y con el que Cobalt usa bastante menos memoria. Si ya usabas Cobalt con el modelo anterior (E5 Small), Cobalt te lo ofrece con un aviso y una tabla que compara los dos.

Dónde: el aviso aparece abajo a la derecha. También puedes cambiar en Ajustes → Opciones avanzadas → Perfil de hardware y motor.

1. Revisa la comparación: respuestas encontradas, preguntas en español, memoria, descarga y velocidad al indexar.
2. Pulsa Cambiar a Granite. Cobalt descarga el modelo y vuelve a indexar tus memorias; verás el progreso en el aviso.
3. Al terminar, Cobalt borra solo el modelo anterior para no dejar archivos sin usar. Si no pudiera, el aviso muestra el botón Borrar el motor anterior.
4. Si no quieres cambiar, pulsa Más tarde (vuelve a aparecer al abrir Cobalt) o No cambiar (no vuelve a aparecer).

Límites: Reindexar puede tardar varios minutos si tienes muchas memorias. Mientras tanto, lo que guarden tus IAs espera en cola. Si algo falla, Cobalt sigue con el modelo anterior.

Palabras clave: nuevo modelo, Granite, E5, mejorar búsqueda, buscar en español, aviso de motor.

[Llévame ahí](cobalt://open/settings)

### Configurar el modelo del asistente

El proveedor elegido responde en el chat de Cobalt.

Dónde: Ajustes → Asistente.

1. Pulsa Añadir proveedor y elige Ollama (local), Claude (Anthropic), OpenAI, Gemini (Google), Compatible con OpenAI o Personalizado.
2. Indica Nombre, Dirección del servidor (URL base) y Clave API según corresponda.
3. Elige un Modelo de la lista desplegable: antes de guardar la clave muestra modelos sugeridos. La lista solo incluye modelos que pueden usar tu memoria (herramientas); en Ollama oculta los modelos instalados que no pueden. Usa Guardar clave y cargar modelos para ver todos los de tu cuenta, o Escribir otro modelo… si el tuyo no aparece.
4. Pulsa Guardar proveedor, Probar conexión y Usar este si hace falta.
5. En la tarjeta puedes usar Editar, Clave API o Eliminar.

Límites: Para buscar, el modelo debe admitir herramientas. Cambiar dirección o protocolo desvincula la clave. Una clave remota requiere HTTPS.

Palabras clave: configurar chat, conectar Ollama, OpenRouter.

[Llévame ahí](cobalt://open/settings/assistant)

### Ver y liberar espacio en disco

Muestra cuánto ocupa Cobalt en tu equipo y te deja quitar los modelos que ya no usas.

Dónde: Ajustes → Opciones avanzadas → Espacio en disco.

1. Revisa el total y lo que ocupa cada parte: memorias, puntos de restauración, modelos, índices de búsqueda y otros.
2. En Modelos sin usar, pulsa Quitar junto al modelo que no necesites. También se borra su índice de búsqueda antiguo.

Límites: El modelo activo no aparece en la lista. Si vuelves a elegir un modelo que quitaste, se descarga de nuevo. Los puntos de restauración se guardan comprimidos y Cobalt borra solo los antiguos.

Palabras clave: espacio, almacenamiento, ocupa mucho, liberar espacio, borrar modelo, tamaño.

[Llévame ahí](cobalt://open/settings)

### Desinstalar Cobalt

Quita todo lo que Cobalt instaló en tu equipo: conexiones con tus IAs, instrucciones globales, hooks de sesión y de git, arranque automático, lanzador y, si quieres, tus datos. También borra las copias de seguridad que Cobalt hizo de los archivos de tus IAs, porque guardan instrucciones viejas de Cobalt; tus propias copias no se tocan.

Dónde: Ajustes → Opciones avanzadas → Desinstalar Cobalt.

1. Pulsa Desinstalar Cobalt… y revisa la lista de lo que se quitará.
2. Elige qué hacer con tus memorias: guardar una copia y luego borrar todo (recomendado), borrar todo, o conservar tus datos en este equipo.
3. Escribe DESINSTALAR para confirmar y pulsa el botón rojo. Si elegiste guardar una copia, primero eliges dónde guardar el archivo .cobalt-backup.
4. Al terminar verás qué se quitó y el paso que falta: quitar el programa de tu sistema. En Windows y macOS, un botón abre esa pantalla. Pulsa Cerrar Cobalt.
5. Cierra y vuelve a abrir tus IAs: las sesiones que seguían abiertas conservan las instrucciones de Cobalt hasta reiniciarse.

Límites: No se puede deshacer. Si la copia falla, no se borra nada. El programa en sí se quita con el gestor de software de tu sistema (o borrando el AppImage). En Windows, quitarlo desde Aplicaciones instaladas también desconecta tus IAs (tus memorias se conservan); en Linux y macOS, si borras el programa sin pasar por aquí, ejecuta antes cobalt --remove-integrations. Una IA que siga abierta ya no puede volver a abrir Cobalt en segundo plano; si abres la app de nuevo, todo vuelve a funcionar. La copia puede importarse en Herramientas de otro equipo.

Palabras clave: desinstalar, borrar todo, eliminar Cobalt, quitar conexiones, empezar de cero, sigue en segundo plano, vuelve a abrirse.

[Llévame ahí](cobalt://open/settings)

## Asistente/chat

### Hacer una pregunta y abrir sus fuentes

El Asistente consulta memorias, archivos y actividad guardados, y puede citar lo que encontró.

Dónde: barra superior Asistente → Chat.

1. Abre Asistente y pulsa Nueva conversación si quieres.
2. Antes de enviar, elige Ámbito si aparece.
3. Escribe tu pregunta y pulsa Enviar. Puedes usar Detener.
4. Pulsa una de las Memorias citadas para ubicarla.
5. En el inspector también puedes pulsar Preguntar al chat sobre esta memoria.

Límites: Requiere proveedor activo. Usa la rama activa y excluye memorias cifradas. El ámbito se conserva.

Palabras clave: preguntar a mis notas, resumir PDF, qué guardé.

### Recuperar y administrar conversaciones

Las conversaciones guardadas permiten continuar una pregunta pendiente.

Dónde: barra superior Asistente → Conversaciones.

1. Abre Conversaciones y elige un chat.
2. Usa Renombrar o Eliminar según necesites.
3. Para ampliar el chat, usa Modo pantalla completa. Puedes Volver al panel lateral.

Límites: Eliminar borra mensajes y acciones de ese chat. Los grupos guardados se conservan.

Palabras clave: historial de chat, reabrir conversación, nombre del chat.

### Confirmar cambios y abrir grupos guardados

El chat puede preparar cambios de carpeta, el archivo de una memoria o un grupo de memorias relacionadas.

Dónde: Asistente → Chat → Pendiente de tu confirmación o Asistente → Grupos.

1. Pide un grupo o un cambio de carpeta, o pide archivar una nota.
2. Lee la tarjeta y pulsa Confirmar o Rechazar. Si se aplicó, puedes usar Deshacer.
3. Para abrir un grupo, entra en Grupos y pulsa Ver en 3D.

Límites: Las Leyes Nucleares no se mueven ni archivan por chat. Cambios posteriores pueden impedir Deshacer. En Solo lectura puedes rechazar.

Palabras clave: guardar colección, agrupar, mover por chat.

## Carpetas

### Crear una carpeta desde la barra lateral

Una carpeta agrupa notas, documentos o memorias de un mismo tema.

Dónde: barra lateral Carpetas → Nueva.

1. Pulsa Nueva.
2. Escribe el Nombre de la carpeta. Puedes Vincular carpeta de código (opcional).
3. Pulsa Crear carpeta.

Si vinculas una carpeta de código que está dentro de otra ya vinculada (por ejemplo, mi-app/api dentro de mi-app), cada archivo pertenece a la carpeta más interior: lo de mi-app/api va a su carpeta y mi-app se queda con el resto, aunque Cobalt vuelva a revisar mi-app.

Límites: Usa la carpeta existente si el nombre está repetido. General no se elimina.

Palabras clave: agregar carpeta, organizar apuntes, proyecto sin código, carpeta dentro de otra, subcarpeta.

### Mover una memoria o varios documentos

El selector cambia la carpeta donde Cobalt organiza las memorias.

Dónde: Mapa → Detalles de la memoria o Biblioteca → Mover a carpeta….

1. Pulsa Mover a carpeta…. Para varios elementos, usa Shift+clic y Mover selección a carpeta….
2. Elige el destino o usa Nueva carpeta.
3. Revisa qué se moverá y pulsa Mover aquí.

Límites: Se mueven todos los fragmentos de cada documento. Sus originales conservan la ruta.

Palabras clave: reclasificar, reasignar, cambiar carpeta.

### Revisar Sin clasificar

Sin clasificar reúne memorias que una IA guardó sin un proyecto conocido.

Dónde: Ajustes → Datos y herramientas → Carpetas y proyectos → Sin clasificar.

1. Pulsa Revisar y mover.
2. Marca las memorias o usa Seleccionar todas.
3. Pulsa Elegir carpeta… y luego Mover.

Límites: Está separado de tus proyectos. Mueve a General lo que quieras compartir.

Palabras clave: notas perdidas, sin proyecto, bandeja sin clasificar.

[Llévame ahí](cobalt://open/tools/projects)

### Eliminar una carpeta

Puedes retirar la carpeta y decidir si su contenido se mueve a otro lugar o sale de tu memoria.

Dónde: barra lateral Carpetas → Opciones de la carpeta → Eliminar carpeta….

1. Pulsa Eliminar carpeta….
2. Elige Mover su contenido a… o Eliminar también su contenido.
3. Escribe el nombre exacto si se solicita y confirma.
4. Para recuperar el estado, busca el punto en Mapa → Más herramientas → Puntos de restauración.

Límites: Conserva los originales. Si una IA vuelve a trabajar en la ruta, la carpeta vinculada puede reaparecer. Una carpeta grande (miles de memorias) puede tardar un rato: si pasan 5 segundos, el diálogo avisa que sigue trabajando; no cierres Cobalt.

Palabras clave: borrar carpeta, conservar notas, quitar proyecto, tarda mucho, carpeta grande.

## Propuestas

### Revisar, editar y resolver propuestas

La bandeja reúne lo que espera tu aprobación antes de guardarse: preferencias que una IA quiso guardar por su cuenta, contenido retenido por parecer instrucciones ocultas y lo encontrado en conversaciones web que pegas en el Puente Web AI. Proponer memorias (Ajustes → Captura automática) también puede añadir lo que detecta en tus sesiones, pero viene apagado: tus IAs ya te preguntan antes de guardar, y esa detección automática recogía mucho ruido.

Dónde: barra superior Abrir bandeja de propuestas o Ajustes → Datos y herramientas → Puente Web AI → Abrir bandeja de propuestas tras buscar propuestas.

1. Abre Pendientes. Pulsa Ver más para ver el Contexto.
2. Usa Editar y Listo para corregir el texto.
3. Pulsa Aceptar o Descartar. Puedes confirmar Aceptar todas o Descartar todas.
4. Consulta Aceptadas y Descartadas. En Aceptadas también ves las preferencias que una IA guardó porque se lo pediste, con tus palabras; pulsa Deshacer si no la querías.

Límites: Las pendientes caducan a los 30 días. Solo lectura impide resolverlas. Revisa los avisos de instrucciones.

Palabras clave: aprobar memoria, propuesta pendiente, detectar decisiones.

## Gráficos personalizados

### Ver un gráfico temporal de una respuesta

El chat de Cobalt puede mostrar una vista temporal para ilustrar una respuesta sobre tus memorias.

Dónde: Asistente → Chat y Mapa → Gráfico de respuesta.

1. Pide una vista, como «Muéstrame las notas de esta semana por carpeta y día, en 2D».
2. Lee los grupos y pulsa un punto para inspeccionarlo.
3. Pulsa Volver al mapa.

Límites: No se guarda ni se exporta. Se cierra al cambiar de sección. En 2D no gira.

Palabras clave: visualizar respuesta, tabla temporal, ordenar por fecha.

### Crear, abrir, exportar o retirar un gráfico guardado

Un gráfico guardado recuerda cómo quieres ver tus memorias y vuelve a reunirlas cada vez que lo abres.

Dónde: Mapa → Disposiciones 3D → Mis gráficos.

1. Pide al chat el gráfico y dile explícitamente que lo guarde («guárdalo en Mis gráficos»). Si no lo dices, el chat solo te lo muestra. Si usas una IA externa, activa Crear gráficos y vuelve a conectarla.
2. Indica el tema, las fechas y cómo agrupar. Puedes pedir tablas, líneas de tiempo, focos, anillos, árboles, comparaciones, pares, formas, un sistema solar (cada proyecto es un planeta que orbita un sol), constelaciones, o cualquier otra imagen que imagines (una ciudad con un edificio por carpeta, un árbol, un mapa…): la IA la compone con formas llenas de tus memorias.
3. Abre el gráfico en Mis gráficos. Pulsa Exportar para compartirlo.
4. Usa Eliminar gráfico y confirma en ¿Eliminar?.

Límites: Exporta la configuración sin las memorias. Las fechas relativas se recalculan. Excluye cifradas. Dibuja todas las memorias (hasta 20.000); en bloques muy llenos los puntos se hacen más finos para que quepan. Para importar un archivo `.cobalt-graph`, usa Importar en Disposiciones 3D.

Palabras clave: mis gráficos, guardar vista, gráfico por día.

### Crear o editar un gráfico sin el chat

El editor de gráficos te deja armar una vista a mano y ver cada cambio al instante: los puntos viajan suavemente a su nuevo lugar.

Dónde: Mapa → Disposiciones 3D → Crear gráfico. Para cambiar uno existente, pulsa el lápiz junto a un gráfico de Mis gráficos o Editar gráfico en la barra del gráfico abierto (también sirve con los gráficos que te mostró el chat).

1. Elige la Forma: Constelaciones, Tabla, Línea de tiempo, Anillos, Sistema solar o Árbol de carpetas.
2. Ajusta cómo agrupar (por proyecto, tema, tipo de nota, carpeta, IA de origen o fecha). En Tabla eliges Filas y Columnas; pulsa Intercambiar ejes para girarla.
3. Filtra por Fechas y Proyectos, y elige Color, Tamaño, 2D o 3D, Mostrar conteos y Unir notas parecidas.
4. Si te equivocas, pulsa Deshacer o Rehacer (o Ctrl+Z / Ctrl+Y).
5. Escribe un Nombre y pulsa Guardar en Mis gráficos. Si editabas uno guardado, pulsa Guardar cambios.
6. Para traer un gráfico que te compartieron, pulsa Importar y elige el archivo `.cobalt-graph`.

Límites: Focos, comparaciones, pares, formas libres y escenas (como «una ciudad») se piden al chat; el editor cambia el resto de sus ajustes. Cerrar el gráfico (Volver al mapa) cierra el editor; lo no guardado se pierde.

Palabras clave: crear gráfico, editar gráfico, intercambiar ejes, deshacer, importar gráfico.

### Agrupar tus notas por tema

Cobalt puede reunir tus notas por tema aunque estén en carpetas distintas: agrupa las que tienen un significado parecido y nombra cada grupo con sus palabras más representativas («Tema 1: factura · pago · cliente»).

Dónde: Asistente → Chat, o cualquier IA conectada que pueda crear gráficos.

1. Pide un gráfico agrupado por tema, por ejemplo «Muéstrame mis notas agrupadas por tema» o «una tabla de temas por proyecto».
2. Pulsa un punto para ver la nota, o guarda el gráfico en Mis gráficos.

Límites: Necesita un modelo de búsqueda instalado. Las notas sin vector aparecen en «Sin vector». Cobalt elige entre 4 y 24 temas según cuántas notas tengas.

Palabras clave: temas, clústeres, agrupar por significado, notas parecidas.

### Volver a la vista original del gráfico

Si mueves la cámara sin querer mientras ves un gráfico de la IA, puedes recuperar su encuadre.

Dónde: Mapa → botón de reiniciar cámara (arriba a la derecha).

1. Pulsa el botón de reiniciar cámara.
2. La cámara vuelve al encuadre original de ese gráfico, no al del mapa.
3. Al pulsar Volver al mapa, la cámara vuelve sola al encuadre normal.

Palabras clave: cámara movida, recentrar, reiniciar vista, perdí el gráfico.

[Llévame ahí](cobalt://open/brain)

## Ayuda

### Empezar con la guía de inicio

La guía de inicio te lleva en tres pasos desde la instalación hasta que tus IAs usan tu memoria.

Dónde: se abre sola la primera vez. Después: Ayuda (botón ?) → Guía de inicio.

1. Conecta tus IAs: activa el interruptor de cada IA instalada. Cobalt la conecta y le da instrucciones para buscar en tu memoria y preguntarte antes de guardar. Cierra y vuelve a abrir esa IA.
2. Compruébalo: copia el mensaje de prueba y pégalo en tu IA. Cuando la IA usa tu memoria, la guía muestra ¡Funciona!.
3. Llena tu memoria: escribe tu primera nota o pulsa Añadir una carpeta.

Límites: Puedes saltar cualquier paso o la guía entera; no vuelve a abrirse sola. Si tu IA no aparece, usa ¿Otra IA? Configurarla a mano.

Palabras clave: empezar, primeros pasos, cómo se usa, no sé qué hacer, configurar, conectar mi IA, tutorial.

### Ver las novedades de cada versión

Después de cada actualización, Cobalt te muestra una vez qué es nuevo y qué se corrigió.

Dónde: se abre sola al abrir Cobalt tras actualizar. Después: Ayuda (botón ?) → Novedades, o Ayuda → Acerca de → Novedades.

1. Lee los apartados Nuevo y Corregido de tu versión.
2. Debajo, en Versiones anteriores, ves las notas de versiones pasadas.
3. Pulsa Entendido o Escape para cerrarla.

Límites: No se abre en una instalación nueva (ahí aparece la guía de inicio). Las notas vienen dentro de la app y se ven sin conexión. Son las mismas de la página de Cobalt y de cada versión en GitHub.

Palabras clave: novedades, qué hay de nuevo, cambios, actualización, notas de la versión, qué se corrigió.

### Leer la ayuda

Esta misma guía, para leerla tú. Tiene un buscador y botones Llévame ahí que abren cada pantalla.

Dónde: botón ? de la cabecera.

El menú lateral tiene cinco entradas: Mapa, Biblioteca, Actividad (Resumen y Registro de llamadas), Conectores y Ajustes (General, Datos y herramientas, y Temas). Las que agrupan varias pantallas muestran pestañas arriba.

1. Pulsa ? en la cabecera.
2. Escribe en Buscar en la ayuda, o elige un tema en Contenido.
3. Pulsa Llévame ahí para ir directo a la pantalla.

Al final, después de las preguntas, Acerca de explica qué es Cobalt y sus principios, y muestra la versión instalada, el botón Ver en GitHub (abre el repositorio de Cobalt en tu navegador), la versión de contratos, el sistema y el botón Buscar ahora para buscar actualizaciones.

Palabras clave: manual, guía, instrucciones, cómo funciona, tutorial, acerca de, versión.

[Llévame ahí](cobalt://open/help)

### Reportar un fallo o sugerir una idea

Cobalt sigue en desarrollo, así que algunas cosas pueden no funcionar a la perfección: tus reportes e ideas ayudan a decidir qué mejorar. Los fallos llegan al autor como reportes en GitHub; las ideas se publican en GitHub Discussions, donde otras personas pueden comentarlas y votarlas. Cobalt no envía nada por su cuenta: abre la página en tu navegador para que lo revises y lo envíes tú.

Dónde: Ayuda (botón ?) → Acerca de → Reportar un fallo o Sugerir una idea. En un mensaje de error: Copiar error o Reportar.

1. Pulsa Reportar un fallo (se abre el formulario con la versión y el sistema ya rellenados) o Sugerir una idea (se abre una idea nueva en GitHub Discussions).
2. Si apareció un error, pulsa Reportar en el propio mensaje: el texto del error se añade al formulario. Con Copiar error lo copias para pegarlo donde quieras.
3. Describe qué pasó y, si quieres, arrastra o pega capturas en el formulario.
4. Pulsa Submit new issue (fallo) o Start discussion (idea) en GitHub.

Si la ventana entera falla, Cobalt muestra Algo falló en Cobalt con Recargar, Copiar error y Reportar. Tus memorias no se ven afectadas.

Límites: Necesitas una cuenta de GitHub para enviar el reporte. Los reportes son públicos; antes de copiar o reportar, Cobalt cambia tu carpeta personal por ~, pero revisa que no quede nada privado.

Palabras clave: bug, error, fallo, reportar, sugerencia, idea, mejora, captura, soporte.

### Preguntarle al chat cómo usar Cobalt

El chat de Cobalt conoce esta guía. Pregúntale «¿cómo hago…?» o «¿puedo…?» y te responde con sí o no, los pasos y un botón Llévame ahí.

Dónde: botón ? de la cabecera → Preguntar al chat, o el botón Asistente.

1. Abre el chat.
2. Pregunta con tus palabras, por ejemplo «¿Puedo cambiar los colores de la app?».
3. Pulsa Llévame ahí en la respuesta para ir a la pantalla.

Palabras clave: preguntar, dudas, soporte, asistente, cómo hago.

### Actualizaciones

Cobalt busca versiones nuevas unos segundos después de abrirse, también cuando lo abrió una de tus IAs en segundo plano, y vuelve a mirar cada 6 horas mientras sigue abierto. Si hay una, aparece un aviso con Actualizar ahora y Más tarde.

Dónde: aviso abajo a la derecha. Interruptor en Ayuda (botón ?) → Acerca de → Buscar actualizaciones al abrir.

1. En el aviso, pulsa Actualizar ahora: Cobalt descarga la versión nueva, comprueba su firma digital y la instala, con una barra de progreso.
2. Cuando diga Actualización instalada, pulsa Reiniciar ahora. En Windows el instalador reinicia Cobalt solo.
3. Más tarde oculta el aviso hasta la próxima vez que abras Cobalt. Omitir esta versión deja de avisarte de esa versión.
4. Si Cobalt está en segundo plano y no tienes la ventana abierta, recibes una notificación del sistema (una sola vez por versión), y tus IAs te lo dicen al empezar una sesión.
5. En Ayuda (botón ?) → Acerca de puedes pulsar Buscar ahora o apagar la búsqueda automática.

Límites: Funciona con un clic en Windows, macOS y el AppImage de Linux. Si instalaste Cobalt con un paquete .deb o .rpm, el botón se llama Descargar la nueva versión: baja el paquete nuevo e instálalo como el primero. Si apagas la búsqueda automática, tampoco hay notificación ni aviso de tus IAs. Cobalt solo instala actualizaciones firmadas por su autor; si la firma no coincide, no instala nada. Tus memorias y ajustes se conservan. Solo se consulta la última versión publicada; no se envía ningún dato tuyo.

Palabras clave: actualizar, versión nueva, update, nueva versión, descargar, reiniciar, instalar actualización, aviso de actualización, notificación, omitir versión.

[Llévame ahí](cobalt://open/settings)

## Atajos

### Guardar una nota rápida

La nota rápida permite guardar una idea breve en Cobalt desde una ventana pequeña.

Dónde: ventana de nota rápida, con Alt+Espacio.

1. Con Cobalt en ejecución, pulsa Alt+Espacio.
2. Escribe la nota y elige una carpeta o General.
3. Pulsa Enter para guardar o Esc para cerrar.

Límites: El sistema debe permitir el atajo. Solo lectura bloquea el guardado.

Palabras clave: apuntar idea, recordatorio, guardar sin abrir la ventana principal.

### Manejar la interfaz con el teclado

Los atajos permiten abrir paneles y cambiar de modo sin buscar sus botones.

Dónde: ventana principal de Cobalt y atajo global de Modo Solo Lectura.

1. Usa Ctrl+B o ⌘B para alternar la barra lateral.
2. Usa Ctrl+J o ⌘J para alternar Asistente. Enter envía y Shift+Enter añade una línea.
3. Usa Esc para salir de pantalla completa o cerrar Conversaciones o el chat.
4. Usa Ctrl+Shift+M o ⌘+Shift+M para alternar Solo lectura.

Límites: Los atajos de la barra lateral y el asistente se omiten al escribir en un campo.

Palabras clave: teclado, shortcut, abrir chat.

## Privacidad y datos

### Impedir cambios con Solo lectura

El modo global protege tus memorias mientras tú y tus IAs las consultan.

Dónde: Ajustes → General → Modo Solo Lectura.

1. Activa Modo Solo Lectura. Mientras esté activo, verás el aviso Solo lectura en la barra superior.
2. Para una sola IA, cambia su Acceso en Conectores.
3. Desactiva el modo global cuando quieras volver a editar o importar.

Límites: El chat y su historial siguen disponibles. La captura puede mostrar eventos.

Palabras clave: incógnito, congelar cambios, proteger memoria.

[Llévame ahí](cobalt://open/settings)

### Cifrar una memoria en la bóveda

La bóveda protege el texto de una memoria para que tus IAs no puedan leerlo.

Dónde: Mapa → Detalles de la memoria → Contenido.

1. Pulsa Cifrar. Usa Configurar clave de bóveda o Desbloquear bóveda si se solicita.
2. Usa Revelar texto u Ocultar texto para controlar lo que ves.
3. Pulsa Descifrar para retirar la protección.

Límites: El cifrado protege la memoria, no el original. El respaldo portátil omite las memorias de la bóveda.

Palabras clave: contraseña, nota privada, proteger texto.

### Comprobar qué recibe el proveedor del chat

El chat muestra las memorias incluidas en la información que recibe el modelo.

Dónde: Asistente → Chat → Enviado al proveedor y Ajustes → Asistente.

1. Comprueba si tu proveedor figura como Local o Remoto.
2. En el chat, abre Enviado al proveedor para revisar las memorias incluidas. Si el Asistente leyó lo que hacen tus IAs, el pie también cuenta las notas del tablón y reservas enviadas (por ejemplo, «0 memorias y 6 notas del tablón»).
3. Usa Ollama en tu equipo para mantener allí el procesamiento.

Límites: Un proveedor remoto puede recibir mensajes, historial, reglas, preferencias y fragmentos filtrados. Excluye el contenido de la bóveda.

Palabras clave: qué sale de mi PC, nube, privacidad de chat.

### Excluir archivos y guardar una copia local

Puedes controlar qué archivos se leen y conservar una copia portátil de las memorias compatibles.

Dónde: Ajustes → Datos y herramientas → Importador → Reporte de importación y Ajustes → Datos y herramientas → Respaldo.

1. Revisa Archivos omitidos.
2. Pon tus propias exclusiones en un archivo .memoryignore del proyecto o de la instalación.
3. Pulsa Crear respaldo y elige una contraseña de cifrado si quieres.

Sin que hagas nada, Cobalt ya omite lo que ignora el .gitignore del proyecto, las carpetas de dependencias, compilación y caché de los lenguajes habituales (por ejemplo node_modules, target, build, .gradle o .cxx), los archivos compilados y binarios, las claves y los archivos .env. Tampoco lee las copias del proyecto (worktrees de git) que algunas IAs crean dentro de la misma carpeta. Para leer algo de eso, añade la regla con ! delante en tu .memoryignore, por ejemplo !Pods/.

Límites: Los datos locales están en la carpeta .cobalt de tu usuario. Los originales se gestionan aparte.

Palabras clave: dónde se guardan mis datos, excluir archivos, omitir secretos, carpetas omitidas, node_modules, compilación.

[Llévame ahí](cobalt://open/tools/backup)

## ¿Puedo…?

**¿Puedo usar Cobalt en mi empresa o venderlo?**
Puedes usarlo gratis en tu empresa, sí: Cobalt es gratis para cualquier persona y cualquier uso, también en empresas y en trabajos que te pagan. Venderlo, no: nadie puede venderlo ni cobrar por instalarlo, alojarlo o darle soporte. Puedes modificarlo y compartir tu versión, siempre que siga siendo gratis, conserve la licencia (Apache 2.0 con Commons Clause), indique qué cambiaste y use otro nombre. Las mejoras también se pueden proponer como contribuciones (pull requests) al repositorio oficial.

**¿Puedo borrar todo lo que guardó una IA concreta?**
Sí. En Limpiar memoria → Por origen, pulsa Borrar todo en esa IA. Antes se guarda un punto de restauración.

**¿Puedo saber si hay una versión nueva de Cobalt?**
Sí. Cobalt lo comprueba al abrirse y cada 6 horas mientras sigue abierto, y te avisa. También puedes pulsar Buscar ahora en Ayuda (botón ?) → Acerca de.

**¿Puedo preguntarle al chat cómo se hace algo en Cobalt?**
Sí. Responde con los pasos y un botón Llévame ahí. También tienes la sección Ayuda.

- **¿Guardar una idea sin abrir la ventana principal?** Sí. Pulsa **Alt+Espacio**, escribe y pulsa **Enter**.
- **¿Crear una carpeta para apuntes de clase?** Sí. Usa **Carpetas → Nueva** y deja sin vincular la ruta de código.
- **¿Dejar una memoria disponible en todas mis carpetas?** Sí. Guárdala o muévela expresamente a **General**.
- **¿Encontrar algo que mi IA guardó sin proyecto?** Sí. Busca **Sin clasificar** en **Ajustes → Datos y herramientas → Carpetas y proyectos**.
- **¿Mover varias notas a la vez?** Sí. Usa **Shift+clic** y **Mover selección a carpeta…**.
- **¿Mover solo una página de un PDF a otra carpeta?** Desde **Mover a carpeta…** se mueve el documento completo.
- **¿Eliminar una carpeta y conservar su contenido?** Sí. Elige **Mover su contenido a…** al eliminarla.
- **¿Recuperar una carpeta que eliminé?** Sí. Busca su punto de restauración en **Mapa → Más herramientas → Puntos de restauración**.
- **¿Importar un PDF o notas de texto?** Sí. Usa **Ajustes → Datos y herramientas → Importador** o arrástralos al **Mapa**.
- **¿Leer texto de una foto o de un PDF escaneado?** Sí. Instala OCR y activa **Extraer texto (OCR)** al importar.
- **¿Importar notas de Obsidian?** Sí. Elige **Carpeta de notas Markdown (.md)**.
- **¿Importar desde Notion en directo?** Todavía no. Está planificado. Puedes traer una exportación en Markdown.
- **¿Importar desde Evernote, Apple Notes, Google Keep o OneNote?** Todavía no. Hay importadores específicos planificados.
- **¿Importar subrayados de Kindle, Zotero o correo?** Todavía no. Están previstos importadores para esos orígenes.
- **¿Traer chats exportados de ChatGPT o Claude?** Sí. Selecciona el formato correspondiente en **Importador**.
- **¿Pegar una conversación web para rescatar decisiones?** Sí. Usa **Puente Web AI → Traer de vuelta**.
- **¿Guardar páginas con una extensión de navegador?** Todavía no. La extensión está planificada.
- **¿Hacer OCR de una captura con un atajo?** Todavía no. Está planificado. Puedes importar una captura existente.
- **¿Pausar importaciones?** Sí, cuando el trabajo ofrece **Pausar** en **Actividad de importación**.
- **¿Cancelar una importación sin perder lo ya guardado?** Sí. Pulsa **Cancelar**. Se conserva el avance guardado.
- **¿Mantener una carpeta al día?** Sí. Vincúlala a un proyecto y activa **Vigilar este proyecto**.
- **¿Evitar que Cobalt lea ciertos archivos?** Sí. Usa las reglas de exclusión de **.memoryignore**.
- **¿Ver en qué página o línea está un fragmento?** Sí, cuando aparece esa ubicación en el inspector o la Biblioteca.
- **¿Volver a enlazar un archivo que cambié de sitio?** Sí. Usa **Re-enlazar archivo**.
- **¿Guardar una plantilla para otros proyectos?** Sí. Usa **Biblioteca → Añadir archivo** o **Marcar Reutilizable** en el inspector.
- **¿Quitar una plantilla de la Biblioteca sin borrar la nota?** Sí. Pulsa **Retirar**.
- **¿Fijar una regla para mis IAs?** Sí. Activa **Ley Nuclear** en **Detalles de la memoria → Más detalles → Gobernanza**.
- **¿Ocultar una memoria y recuperarla después?** Sí. Usa **Archivar** y luego **Restaurar memoria**.
- **¿Borrar todas las memorias de un origen con un botón?** Sí, desde Mapa → Más herramientas → Limpiar duplicados → Por origen. Cobalt crea antes un punto de restauración.
- **¿Ver qué IA leyó una memoria?** Sí. Mira **Más detalles → IAs que usan esta memoria** en Detalles de la memoria.
- **¿Repetir una búsqueda de mi IA en el mapa?** Sí. Usa **Replay en 3D** en **Historial de consultas**.
- **¿Ver cuánto dinero ahorré?** Sí, como estimación. Configura precios en **Ajustes → Opciones avanzadas → Ahorro**.
- **¿Ver qué modelo usó mi IA externa en Actividad?** La vista identifica la aplicación, no su modelo.
- **¿Cómo sé si mi IA se inventa algo?** Cuando Cobalt no tiene nada sobre lo que preguntas, tu IA te lo dice: no estaba en tu memoria y lo buscó o respondió por su cuenta. Si dos notas se contradicen y ninguna tiene más respaldo, tu IA te pregunta cuál es la correcta. Las notas que guarda una IA sin indicar su seguridad cuentan como deducidas (0,7), no como verificadas, y una suposición nunca desplaza a un dato más seguro.
- **¿Conectar varias IAs a la misma memoria?** Sí. Activa los clientes compatibles en **Conectores**. Si cada una trabaja en su propia copia del proyecto (worktree de git), todas comparten las memorias del proyecto y cada una comprueba los archivos de su copia. Para que no se pisen, **Coordinar agentes** viene activado en Herramientas opcionales: las IAs reservan antes de editar y Cobalt les avisa de lo que hacen las demás.
- **¿Dejar que una IA lea sin cambiar nada?** Sí. Elige **Solo lectura** en su **Acceso**.
- **¿Usar una IA que solo tengo en el navegador?** Sí. Lleva y trae información manualmente con **Puente Web AI**.
- **¿Retomar con otra IA donde me quedé?** Sí. Pídele a una IA conectada que guarde un relevo y a la siguiente que lo retome en el mismo proyecto. El relevo es temporal. Cobalt también apunta solo dónde se detuvo cada IA cuando esa sesión cambió archivos (una sesión de solo preguntas no deja nota), pero un relevo que tú pediste siempre tiene prioridad sobre esas notas automáticas. Al empezar, cada IA ve el relevo pendiente, pero solo se da por recogido cuando una IA lo retoma de verdad: otra IA que arranque en el mismo proyecto ya no se lo lleva.
- **¿Las otras IA ven lo que decidí con una?** Sí. Al empezar en un proyecto, cada IA conectada recibe las decisiones y notas guardadas de ese proyecto, una línea cada una y las más recientes primero; las más antiguas las encuentra al buscar. Si al guardar algo nuevo hay una nota del mismo tema que dice otra cosa, la IA te pregunta cuál vale.
- **¿Impedir que se guarden sugerencias sin revisarlas?** Sí. **Propuestas** requiere que apruebes qué se guarda.
- **¿Recuperar una propuesta pendiente después de un mes?** Las pendientes caducan a los 30 días.
- **¿Chatear con mis notas sin enviarlas a internet?** Sí. Configura Ollama en tu propio equipo.
- **¿Usar OpenRouter o un servidor compatible con OpenAI?** Sí. Configura su dirección y modelo en **Ajustes → Asistente**.
- **¿Cambiar de proveedor sin perder mis conversaciones?** Sí. Activa el nuevo con **Usar este**. Responderá los turnos siguientes.
- **¿Pedirle al chat que cambie una nota de carpeta?** Sí. Lee la tarjeta y pulsa **Confirmar**.
- **¿Pedirle al chat que edite el texto o etiquete una memoria?** Todavía no. Son acciones previstas. Puedes editar texto y categoría en el inspector.
- **¿Dictarle al asistente o escuchar sus respuestas en voz alta?** Todavía no. El **Modo Voz** está planificado.
- **¿Reunir apuntes de un tema y volver a abrirlos?** Sí. Pide un grupo, confírmalo y usa **Grupos → Ver en 3D**.
- **¿Tener perfiles de memorias para personas de mi familia?** Todavía no. **Personas** está planificado.
- **¿Hacer tarjetas de estudio, cuestionarios o repaso espaciado?** Todavía no. Son funciones previstas del **Modo Estudio**.
- **¿Exportar tarjetas a Anki?** Todavía no. Está previsto en el plan de estudio avanzado.
- **¿Activar módulos de Estudio, Reuniones o Diario?** Todavía no. Los módulos y perfiles están planificados.
- **¿Parar el giro del mapa?** Sí. Usa **Pausar giro** o activa **Movimiento reducido**. Además se detiene solo tras 3 minutos sin uso y vuelve al mover el ratón.
- **¿Guardar un gráfico de mis proyectos por día?** Sí. Pídelo como gráfico guardado y ábrelo en **Mis gráficos**.
- **¿Importar un archivo de gráfico que me compartieron?** Sí. En el creador de gráficos pulsa Importar y elige el archivo `.cobalt-graph`. **Mis gráficos** ofrece abrir, exportar y eliminar los guardados.
- **¿Compartir un tema con otra persona?** Sí. Pulsa **Exportar** en **Mis temas** y comparte el archivo.
- **¿Publicar mi tema en el catálogo de la comunidad?** Todavía no. La publicación está planificada.
- **¿Proteger una nota para que mis IAs no puedan leerla?** Sí. Pulsa **Cifrar** en **Detalles de la memoria → Contenido**.
- **¿Que las decisiones de un proyecto no aparezcan en otro?** Sí, es así siempre. Cada IA recibe las memorias del proyecto en el que trabaja y las globales; las de tus otros proyectos solo si se lo pides.
- **¿Que mi IA guarde las memorias en español?** Sí. Pídeselo: te explicará una vez por qué se recomienda el inglés y, si lo prefieres así, las guardará en español y te ofrecerá guardar tu elección como preferencia.
- **¿Llevar a otro equipo las notas cifradas y los puntos de control?** Todavía no. Los respaldos portátiles los omiten. El traslado está pendiente.
- **¿Proteger con contraseña una copia portátil?** Sí. Usa **Ajustes → Datos y herramientas → Respaldo** y escribe una contraseña para el archivo.
- **¿Poner contraseña a una cápsula?** Todavía no. Usa **Respaldo** si necesitas proteger la copia con contraseña.
- **¿Añadir credenciales de un Qdrant remoto o un Chroma autenticado?** Todavía no. Está planificado.
- **¿Instalar cualquier motor o modelo de búsqueda como complemento?** Todavía no. Los complementos y modelos personalizados están planificados.
- **¿Usar Cobalt en el móvil o sincronizar entre dispositivos?** Todavía no. La app móvil y la sincronización cifrada están previstas a largo plazo.
- **¿Compartir mi memoria en vivo con mi equipo?** Todavía no. Las memorias compartidas están previstos a largo plazo.
- **¿Recibir actualizaciones automáticas firmadas?** Sí. Cobalt avisa cuando hay una versión nueva, la descarga, comprueba su firma digital y la instala cuando pulsas Actualizar ahora.
- **¿Desinstalar Cobalt, sus conexiones y todos sus datos desde Ajustes?** Sí. Usa **Ajustes → Opciones avanzadas → Desinstalar Cobalt**; antes puedes guardar una copia de tus memorias.
