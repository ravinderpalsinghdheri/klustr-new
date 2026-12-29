package app

import (
	"errors"
	"os"
	"path/filepath"
	"time"

	"klustr/internal/audit"

	"github.com/wailsapp/wails/v3/pkg/application"
)

// AccessHistoryInfo tells the Logs view whether the connection history works
// and who it records as the user.
type AccessHistoryInfo struct {
	Available bool         `json:"available"`
	Error     string       `json:"error"`
	User      string       `json:"user"`
	Path      string       `json:"path"`
	Health    audit.Health `json:"health"`
}

func (a *App) AccessHistoryInfo() AccessHistoryInfo {
	info := AccessHistoryInfo{Available: a.history != nil, User: audit.CurrentUser(), Path: audit.DefaultPath(), Health: a.history.Health()}
	if a.historyErr != nil {
		info.Error = a.historyErr.Error()
	}
	return info
}

// ListAccessSessions returns one page of the SSH connection history.
func (a *App) ListAccessSessions(filter audit.Filter) (audit.Page, error) {
	return a.history.List(filter)
}

// GetAccessSession returns a session with its timeline.
func (a *App) GetAccessSession(id string) (audit.Detail, error) {
	return a.history.Get(id)
}

func (a *App) SetAccessSessionBookmark(id string, bookmarked bool) error {
	return a.history.SetBookmark(id, bookmarked)
}

// ServerAccessSummary counts a server's recorded sessions.
func (a *App) ServerAccessSummary(serverID string) (audit.Summary, error) {
	return a.history.ServerSummary(serverID)
}

// AccessHistoryFacets lists the users, remote users and source addresses seen,
// for the filters.
func (a *App) AccessHistoryFacets() (audit.Facets, error) {
	return a.history.Facets()
}

// AddAccessComment adds a comment by the current user to a session.
func (a *App) AddAccessComment(sessionID, category, text string) (audit.Comment, error) {
	return a.history.AddComment(sessionID, category, text)
}

// EditAccessComment and DeleteAccessComment change only the current user's
// own comments; every version stays in the comment's history.
func (a *App) EditAccessComment(id int64, category, text string) error {
	return a.history.EditComment(id, category, text)
}

func (a *App) DeleteAccessComment(id int64) error {
	return a.history.DeleteComment(id)
}

// AddAccessReference ties a session to a deployment, incident, change,
// maintenance ticket or task.
func (a *App) AddAccessReference(sessionID, refType, refID, description string) (audit.Reference, error) {
	return a.history.AddReference(sessionID, refType, refID, description)
}

func (a *App) RemoveAccessReference(id int64) error {
	return a.history.RemoveReference(id)
}

// ExportAccessHistory saves the sessions the filter matches as CSV or JSON,
// owner-only, and notes the export in the admin trail. It returns the path,
// "" when the user cancels.
func (a *App) ExportAccessHistory(filter audit.Filter, format string) (string, error) {
	data, count, err := a.history.Export(filter, format)
	if err != nil {
		return "", err
	}
	path, err := a.wails.Dialog.SaveFileWithOptions(&application.SaveFileDialogOptions{
		Filename: "nemesis-connection-history-" + time.Now().Format("20060102-150405") + "." + format,
		Title:    "Export connection history",
	}).PromptForSingleSelection()
	if err != nil || path == "" {
		return "", err
	}
	if err := os.WriteFile(path, data, 0o600); err != nil {
		return "", errors.New("write failed: " + err.Error())
	}
	if err := a.history.RecordExport(format, count, filter, filepath.Base(path)); err != nil {
		return path, errors.New("the file was saved, but the export could not be noted in the admin trail: " + err.Error())
	}
	return path, nil
}

func (a *App) AccessRetention() (audit.Retention, error) {
	return a.history.RetentionPolicy()
}

func (a *App) SetAccessRetention(policy audit.Retention) error {
	return a.history.SetRetentionPolicy(policy)
}

// PreviewAccessRetention tells what deleting by policy would remove now.
func (a *App) PreviewAccessRetention(policy audit.Retention) (audit.RetentionPreview, error) {
	return a.history.PreviewRetention(policy)
}

// ApplyAccessRetention deletes what the preview showed, only when the user
// confirmed that many sessions.
func (a *App) ApplyAccessRetention(policy audit.Retention, expected int) (int, error) {
	return a.history.ApplyRetention(policy, expected)
}

// AccessAdminTrail lists the exports, policy changes and deletions.
func (a *App) AccessAdminTrail() ([]audit.AdminEvent, error) {
	return a.history.AdminTrail(100)
}
