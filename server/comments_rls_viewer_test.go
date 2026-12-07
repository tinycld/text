package text

import (
	"net/http"
	"strings"
	"testing"

	"ganigeorgiev.com/pocketbase/pocketbase/tests"
)

// A viewer reads the document but takes no part in its comments: the editor
// hides them (hello.canComment is false for a viewer), and the REST rules
// must refuse them too, or a viewer reads and posts comments over plain REST.
// The roles that may comment match canCommentForConn: owner, editor and
// commentor (and the document's creator, who is its owner).

func TestTextCommentsRLS_ViewerCannotList(t *testing.T) {
	env := setupTextCommentsRLSApp(t)
	user, token := commentsUser(t, env.app, "viewer-list@test.local", false)
	shareWith(t, env, user, "viewer")

	(&tests.ApiScenario{
		Method:                http.MethodGet,
		URL:                   "/api/collections/text_comments/records",
		Headers:               map[string]string{"Authorization": token},
		ExpectedStatus:        200,
		ExpectedContent:       []string{`"totalItems":0`},
		NotExpectedContent:    []string{"SECRET-COMMENT-BODY"},
		TestAppFactory:        func(t testing.TB) *tests.TestApp { return env.app },
		DisableTestAppCleanup: true,
	}).Test(t)
}

func TestTextCommentsRLS_ViewerCannotView(t *testing.T) {
	env := setupTextCommentsRLSApp(t)
	user, token := commentsUser(t, env.app, "viewer-view@test.local", false)
	shareWith(t, env, user, "viewer")

	(&tests.ApiScenario{
		Method:                http.MethodGet,
		URL:                   "/api/collections/text_comments/records/" + env.comment.Id,
		Headers:               map[string]string{"Authorization": token},
		ExpectedStatus:        404,
		ExpectedContent:       []string{`"message"`},
		NotExpectedContent:    []string{"SECRET-COMMENT-BODY"},
		TestAppFactory:        func(t testing.TB) *tests.TestApp { return env.app },
		DisableTestAppCleanup: true,
	}).Test(t)
}

func TestTextCommentsRLS_ViewerCannotCreate(t *testing.T) {
	env := setupTextCommentsRLSApp(t)
	user, token := commentsUser(t, env.app, "viewer-create@test.local", false)
	shareWith(t, env, user, "viewer")

	(&tests.ApiScenario{
		Method: http.MethodPost,
		URL:    "/api/collections/text_comments/records",
		Body: strings.NewReader(`{"drive_item":"` + env.item.Id +
			`","comment_id":"c-viewer","body":"x","author":"` + user.Id + `","author_name":"Tester"}`),
		Headers: map[string]string{
			"Authorization": token, "Content-Type": "application/json",
		},
		ExpectedStatus:        400,
		ExpectedContent:       []string{`"message"`},
		TestAppFactory:        func(t testing.TB) *tests.TestApp { return env.app },
		DisableTestAppCleanup: true,
	}).Test(t)
}

// The positive control for the viewer tests: a commentor still reads them.
func TestTextCommentsRLS_CommentorCanList(t *testing.T) {
	env := setupTextCommentsRLSApp(t)
	user, token := commentsUser(t, env.app, "commentor-list@test.local", false)
	shareWith(t, env, user, "commentor")

	(&tests.ApiScenario{
		Method:                http.MethodGet,
		URL:                   "/api/collections/text_comments/records",
		Headers:               map[string]string{"Authorization": token},
		ExpectedStatus:        200,
		ExpectedContent:       []string{`"totalItems":1`, "SECRET-COMMENT-BODY"},
		TestAppFactory:        func(t testing.TB) *tests.TestApp { return env.app },
		DisableTestAppCleanup: true,
	}).Test(t)
}

// The role test must read the caller's own share row: a viewer must not pass
// because another user on the same document is a commentor.
func TestTextCommentsRLS_ViewerCannotListBesideACommentor(t *testing.T) {
	env := setupTextCommentsRLSApp(t)
	viewer, token := commentsUser(t, env.app, "viewer-beside@test.local", false)
	shareWith(t, env, viewer, "viewer")
	other, _ := commentsUser(t, env.app, "commentor-beside@test.local", false)
	shareWith(t, env, other, "commentor")

	(&tests.ApiScenario{
		Method:                http.MethodGet,
		URL:                   "/api/collections/text_comments/records",
		Headers:               map[string]string{"Authorization": token},
		ExpectedStatus:        200,
		ExpectedContent:       []string{`"totalItems":0`},
		NotExpectedContent:    []string{"SECRET-COMMENT-BODY"},
		TestAppFactory:        func(t testing.TB) *tests.TestApp { return env.app },
		DisableTestAppCleanup: true,
	}).Test(t)
}
