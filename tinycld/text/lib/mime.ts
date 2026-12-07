// DOCX_MIME_TYPE is the canonical MIME type of a text document (a new
// document is created with it). The opener actions' `isApplicable`
// check uses isTextEditableMime below, which also accepts RTF.
export const DOCX_MIME_TYPE =
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document'

// RTF MIME types the text editor also opens. Browsers report either of
// these for .rtf; both map to omnidoc FormatRTF server-side, and the
// bootstrap/flush paths bridge RTF ↔ docx around the ProseMirror model.
export const RTF_MIME_TYPE = 'application/rtf'
export const RTF_MIME_TYPE_ALT = 'text/rtf'

// TEXT_EDITOR_MIME_TYPES is the full set the opener actions and preview
// registration match on.
export const TEXT_EDITOR_MIME_TYPES = [DOCX_MIME_TYPE, RTF_MIME_TYPE, RTF_MIME_TYPE_ALT]

// isTextEditableMime reports whether the text editor can open a file of this
// mime — used by the opener actions' isApplicable predicates.
export function isTextEditableMime(mimeType: string): boolean {
    return (TEXT_EDITOR_MIME_TYPES as string[]).includes(mimeType)
}

// sourceFileFormat names the format of a document's stored file. The save
// keeps an RTF item RTF (server/source_format.go), so its download is RTF.
export function sourceFileFormat(mimeType: string): { extension: string; mimeType: string } {
    if (mimeType === RTF_MIME_TYPE || mimeType === RTF_MIME_TYPE_ALT) {
        return { extension: 'rtf', mimeType }
    }
    return { extension: 'docx', mimeType: DOCX_MIME_TYPE }
}

// withExtension gives a download name the stored file's extension, unless
// the document name already ends with it.
export function withExtension(name: string, extension: string): string {
    const suffix = `.${extension}`
    return name.toLowerCase().endsWith(suffix) ? name : `${name}${suffix}`
}
