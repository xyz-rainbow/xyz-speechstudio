# Persona y Perfiles — filtros de catálogo

## Diseño compartido
Persona y Voice Profiles reutilizan PersonaFilterPanel: búsqueda compacta, ocho controles de cuatro columnas (dos en espacios estrechos), menús coherentes, botón Filters, Reset y Apply. Persona: Official/Community independientes y Online/Local. Voice Profiles: Local/Downloaded independientes; el indicador circular verde/amarillo/rojo refleja preparación de referencia y requisitos del motor, no calidad acústica medida. Share Profile se inicia solo desde perfiles locales, sujeto a consentimiento; no se ofrece para referencias marcadas como descargadas.

## Filtros
- Language, Region, Accent: dependientes y dinámicos, con metadatos declarados; región sin código regional se considera sin especificar.
- Gender: female, male, neutral, androgynous.
- Vocal Age: child, teen, young, adult, middle_aged, mature.
- Vocal Quality: 50 categorías en cinco grupos.
- Use Case: 30 categorías en seis grupos.
- Sort: nombre ascendente/descendente, más recientes, audio más corto.
- Any no filtra; Unspecified selecciona registros sin valor clasificado. Para Sort, Any usa orden alfabético por defecto y Unspecified conserva el orden original.

La taxonomía canónica src/utils/persona-taxonomy.json reúne IDs estables, traducciones ES/EN, alias exactos y términos ambiguos de búsqueda. Cualidades y usos permiten OR dentro de la dimensión; las ocho dimensiones se combinan con AND. Menús agrupados con búsqueda y recuentos en los datos recibidos. Categorías con cero coincidencias se ocultan si hay registros disponibles; se conservan en el esquema.

Los nuevos perfiles descargados guardan source=persona_download y los metadatos de facetas declarados. Los perfiles antiguos sin marca se tratan como Local sin atribuirles procedencia o cualidades desconocidas. El catálogo remoto y la publicación no se activarán hasta disponer de infraestructura y autorización.

La internacionalización completa de la app (16 locales previstos, RTL árabe) es una fase separada; no confundir idioma de interfaz con idioma del motor. El filtrado actual opera en los registros recibidos: antes de activar la biblioteca pública se requiere paginación y facetas globales del servidor. No se distribuyen referencias sin derechos verificados.
