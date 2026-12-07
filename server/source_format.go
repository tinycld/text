package text

import (
	"bytes"
	"context"
	"errors"
	"fmt"

	"github.com/nathanstitt/omnidoc/pkg/omnidoc"
)

// The text editor's model is docx-shaped: import walks a low-level
// *docx.Document into ProseMirror, and export builds a *docx.Document back.
// RTF documents are supported by bridging through docx at the byte level —
// omnidoc converts RTF <-> DOCX losslessly enough for the editor, and
// this keeps the entire ProseMirror pipeline (tracked changes, images,
// tables) unchanged. The bridge lives here so bootstrap/flush/render share
// one definition of "which mimes are editable" and how to convert.

// rtfMimeType / rtfMimeTypeAlt are the two MIME types browsers report for
// .rtf uploads; both map to omnidoc FormatRTF.
const (
	rtfMimeType    = "application/rtf"
	rtfMimeTypeAlt = "text/rtf"
)

// errNotEditable marks a drive item whose type the editor cannot open. Such an
// item gets no room, and a flush never writes into it: the flush writes docx
// (or RTF) bytes, which would replace the item's own content, for example the
// text of a .md or .txt file.
var errNotEditable = errors.New("text: not an editable document type")

// isEditableMime reports whether the text editor can open a drive item with
// this mime — docx natively, RTF via the bridge.
func isEditableMime(mimeType string) bool {
	switch mimeType {
	case docxMimeType, rtfMimeType, rtfMimeTypeAlt:
		return true
	default:
		return false
	}
}

// isRTFMime reports whether the mime is one of the RTF variants.
func isRTFMime(mimeType string) bool {
	return mimeType == rtfMimeType || mimeType == rtfMimeTypeAlt
}

// sourceBytesToDocx normalizes a drive item's stored bytes to docx so the
// docx-shaped import/render pipeline can consume them. docx passes through
// untouched; RTF is converted via omnidoc. Any other mime returns
// errNotEditable: reading it as docx would seed an empty room.
func sourceBytesToDocx(ctx context.Context, mimeType string, data []byte) ([]byte, error) {
	if !isEditableMime(mimeType) {
		return nil, fmt.Errorf("%w: %q", errNotEditable, mimeType)
	}
	if len(data) == 0 || !isRTFMime(mimeType) {
		return data, nil
	}
	doc, err := omnidoc.OpenBytesAs(omnidoc.FormatRTF, data)
	if err != nil {
		return nil, fmt.Errorf("text: open rtf: %w", err)
	}
	var buf bytes.Buffer
	if err := doc.WriteDOCX(ctx, &buf, omnidoc.DOCXOptions{}); err != nil {
		return nil, fmt.Errorf("text: rtf->docx: %w", err)
	}
	return buf.Bytes(), nil
}

// docxBytesToSource converts the docx bytes the editor produces back into the
// item's original format for saving. docx items keep the docx bytes; RTF items
// get RTF back so opening a .rtf and saving preserves the format ("own your
// data"). Returns the bytes plus the filename extension the flush should use.
// Any other mime returns errNotEditable, so docx bytes never replace the
// content of a file of another type.
func docxBytesToSource(ctx context.Context, mimeType string, docxBytes []byte) (out []byte, ext string, err error) {
	if !isEditableMime(mimeType) {
		return nil, "", fmt.Errorf("%w: %q", errNotEditable, mimeType)
	}
	if !isRTFMime(mimeType) {
		return docxBytes, "docx", nil
	}
	doc, err := omnidoc.OpenBytesAs(omnidoc.FormatDOCX, docxBytes)
	if err != nil {
		return nil, "", fmt.Errorf("text: reopen docx for rtf save: %w", err)
	}
	var buf bytes.Buffer
	if err := doc.WriteRTF(ctx, &buf, omnidoc.RTFOptions{}); err != nil {
		return nil, "", fmt.Errorf("text: docx->rtf: %w", err)
	}
	return buf.Bytes(), "rtf", nil
}
