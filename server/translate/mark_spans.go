package translate

import (
	"fmt"

	ycrdt "github.com/skyterra/y-crdt"
)

// MarkSpan is one run of text in the document that carries a mark.
// Index and Length count UTF-16 code units inside Text, the unit Yjs uses
// for text positions on both the Go and the JS side.
type MarkSpan struct {
	Text   *ycrdt.YXmlText
	Index  int
	Length int
	// AttrKey is the Y attribute key the mark is stored under: the bare
	// mark name, or the name with y-tiptap's `--<hash>` suffix when the
	// mark type allows overlapping marks.
	AttrKey string
	// Attrs is the mark's attribute map; nil for a mark with no attrs.
	Attrs map[string]any
}

// FindMarkSpans returns every run of text carrying the named mark, in
// document order.
func FindMarkSpans(doc *ycrdt.Doc, markName string) ([]MarkSpan, error) {
	frag, ok := doc.GetXmlFragment(xmlFragmentName).(*ycrdt.YXmlFragment)
	if !ok {
		return nil, fmt.Errorf("translate: GetXmlFragment did not return *YXmlFragment")
	}
	var spans []MarkSpan
	for _, child := range frag.ToArray() {
		spans = appendMarkSpans(spans, child, markName)
	}
	return spans, nil
}

func appendMarkSpans(spans []MarkSpan, item any, markName string) []MarkSpan {
	switch v := item.(type) {
	case *ycrdt.YXmlElement:
		for _, child := range v.ToArray() {
			spans = appendMarkSpans(spans, child, markName)
		}
	case *ycrdt.YXmlText:
		spans = appendTextMarkSpans(spans, v, markName)
	}
	return spans
}

func appendTextMarkSpans(spans []MarkSpan, text *ycrdt.YXmlText, markName string) []MarkSpan {
	index := 0
	for _, op := range text.ToDelta(nil, nil, nil) {
		if !op.IsInsertDefined {
			continue
		}
		length := 1
		if s, ok := op.Insert.(string); ok {
			length = ycrdt.StringLength(s)
		}
		for key, value := range op.Attributes {
			if stripYTiptapHashSuffix(key) != markName {
				continue
			}
			span := MarkSpan{Text: text, Index: index, Length: length, AttrKey: key}
			if attrs, ok := value.(map[string]any); ok {
				span.Attrs = attrs
			}
			spans = append(spans, span)
		}
		index += length
	}
	return spans
}

// RemoveMarkSpans removes the marks FindMarkSpans found, in one
// transaction. Removing a format never moves text, so the spans' indexes
// stay valid while the loop runs.
func RemoveMarkSpans(doc *ycrdt.Doc, spans []MarkSpan) {
	if len(spans) == 0 {
		return
	}
	doc.Transact(func(_ *ycrdt.Transaction) {
		for _, s := range spans {
			s.Text.Format(s.Index, s.Length, ycrdt.Object{s.AttrKey: nil})
		}
	}, nil)
}
