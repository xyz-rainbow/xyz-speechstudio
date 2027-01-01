# Persona — Filtros de catálogo

## Diseño

- Búsqueda compacta por nombre, descripción, autor, idioma, región y etiquetas originales.
- Oficial y Comunidad son controles independientes; ambos activos muestran todo, ninguno activo no muestra registros.
- Panel Filtros con Aplicar, Restablecer y contador de selecciones activas.
- Biblioteca en línea y biblioteca local conservan el mismo esquema, sin una URL ni cabeceras introducidas por el usuario.

## Taxonomía

| Dimensión | Valores |
|---|---|
| Idioma | Código principal BCP47, etiqueta localizada; dinámico |
| Región | Locale específico, dinámico y dependiente del idioma |
| Acento | Metadato declarado, dinámico y dependiente del idioma |
| Género | female, male, neutral |
| Edad vocal | young, adult, middle_aged, mature |
| Cualidad | warm, natural, clear, calm, professional, friendly, deep, expressive, confident, energetic, soft, conversational, narrative, elegant, authoritative, persuasive, cheerful, dramatic, versatile, textured |
| Uso | audiobook, podcast, documentary, education, conversation, advertising, social, corporate, characters, relaxation, news |
| Orden | name_asc, name_desc, newest, duration |

Claves estables e independientes del idioma; los textos de las categorías controladas se localizan en el sistema i18n. Idiomas y regiones se muestran mediante Intl.DisplayNames. Las etiquetas libres de los autores se conservan; aliases explícitos agrupan formatos y sinónimos reconocidos sin inventar atributos para voces sin metadatos.

Las dimensiones se combinan con AND y los dos orígenes con OR. Las variantes regionales se conservan aunque se agrupen por idioma. Los campos opcionales gender, accent y useCases siguen siendo opcionales en registros antiguos.

La duración como filtro, compatibilidad del motor, instalación, favoritos, popularidad y licencia son ampliaciones futuras que requieren datos verificables. No debe inferirse edad, género o identidad de una voz por su nombre, ni tratar etiquetas descriptivas como mediciones acústicas.

La implementación actual filtra los registros recibidos por el cliente. Antes de activar la biblioteca pública se requiere paginación y facetas globales en el servidor (no contar solo la primera página), y verificar permisos de publicación y descarga.
