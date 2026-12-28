// Package agentui presents public Personal Agent frames. All operations go
// through the Shell's resident channel. Rendered content grants no authority.
package agentui

import (
	"encoding/json"
	"regexp"
	"slices"
	"strings"
)

type object = map[string]any

var (
	uuid   = regexp.MustCompile("^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$")
	digest = regexp.MustCompile("^[a-f0-9]{64}$")
)

func decode(value any, target any) bool {
	raw, err := json.Marshal(value)
	return err == nil && string(raw) != "null" && json.Unmarshal(raw, target) == nil
}

type status struct {
	State, Message, Transcript, OwnerTurnID, VoiceFailure string
	Level                                                 float64
	OwnerOnly, StopInput, CancelInput                     bool
	TextInput, ReplyInput, VoiceInput                     *bool
	ReplyTo                                               *reference
	ReplyPresentation                                     *presentation
	ReplyActions                                          []replyAction
	Agents                                                struct {
		State, BotRevision string
		Tasks              []task
	}
	Conversation struct {
		Revision     int64
		Turns        []turn
		OmittedCount int
	}
	Remote struct {
		State                                                               string
		Messages                                                            []update
		Replies                                                             []remoteReply
		Decisions                                                           []decision
		SupersededMessages                                                  []reference
		OmittedReplies, ExpiredReplies, ExpiredMessages, Omitted, HeldCount int
		HasMore                                                             bool
	}
	Notifications          []struct{ ID, Message string }
	Judgment               *struct{ Status, Provider string }
	Jev                    struct{ Status string }
	Proposals              []proposal
	ProposalCapabilities   *capabilities
	ProposalPartialFailure bool
	ProposalError          string
	ProposalReply          *struct {
		ID, ValidUntil string
		ExpiresAt      int64
	}
}

type task struct {
	TaskID, State, UpdatedAt string
	Identity                 *identity
}

type turn struct {
	ID, State, Message, Transcript, ThreadID string
	At                                       float64
	ReplyTo                                  *reference
	ReplyPresentation                        *presentation
}

type reference struct{ MessageID, SourceKey, SourceRevision string }

func (r reference) valid() bool {
	return digest.MatchString(r.MessageID) && digest.MatchString(r.SourceRevision) &&
		strings.TrimSpace(r.SourceKey) != "" && len(r.SourceKey) <= 256 && !strings.ContainsAny(r.SourceKey, "\r\n\t")
}

func (r reference) wire() object {
	return object{"messageId": r.MessageID, "sourceKey": r.SourceKey, "sourceRevision": r.SourceRevision}
}

type source struct {
	Key, Revision, ThreadID, SessionID, Machine, Project, SessionName, TaskName, Availability, Control string
	HistoryTruncated                                                                                   bool
}

func (s source) title() string {
	if s.SessionName != "" {
		return s.SessionName
	}
	if s.TaskName != "" {
		return s.TaskName
	}
	if parts := strings.FieldsFunc(s.Project, func(r rune) bool { return r == '/' || r == '\\' }); len(parts) > 0 {
		return parts[len(parts)-1] + " task"
	}
	return "Pi task"
}

type update struct {
	ID, Text, SourceText string
	At                   float64
	Sources              []source
	OmittedSources       int
	ReplyPresentation    *presentation
}

type remoteReply struct {
	ID, ThreadID, SessionID, Status, Text, Answer string
	ReplyTo                                       reference
	At                                            float64
}

type decision struct {
	ID, ThreadID, SessionName, TaskName, Kind, Label string
	At                                               float64
}

type replyAction struct {
	ID, TargetTurnID, Context, Label string
	ExpiresAt                        int64
}

func (f *status) textOnly() bool       { return f.VoiceInput != nil && !*f.VoiceInput }
func (f *status) localRecording() bool { return f.State == "recording" && !f.textOnly() }
func (f *status) ready() bool          { return f.State == "idle" || f.State == "error" }
func (f *status) connected() bool      { return f.State != "unavailable" && f.State != "connecting" }
func (f *status) replyEnabled() bool   { return f.connected() && f.ReplyInput != nil && *f.ReplyInput }
func (f *status) botsAvailable() bool {
	return f.connected() && f.Agents.State == "live" && f.Agents.BotRevision != ""
}
func (f *status) capabilities() capabilities {
	if !f.connected() {
		return capabilities{}
	}
	if f.ProposalCapabilities != nil {
		return *f.ProposalCapabilities
	}
	return capabilities{Read: true, Respond: true, Acknowledge: true}
}

func (f *status) phase() string {
	switch f.State {
	case "recording":
		return "listening"
	case "starting":
		return "preparing"
	case "thinking":
		if strings.TrimSpace(f.Message) != "" {
			return "replying"
		}
	case "idle":
		if f.Agents.State == "live" && len(f.Agents.Tasks) > 0 {
			return "working"
		}
	}
	return f.State
}

func (f *status) caption() string {
	switch f.State {
	case "connecting":
		return "Checking Personal Agent…"
	case "unavailable":
		return "Connection unavailable"
	case "error":
		return "Request failed"
	case "recording":
		if f.textOnly() {
			return "Recording on the desk…"
		}
		return "Listening…"
	case "transcribing":
		return "Transcribing…"
	case "starting":
		return "Starting…"
	case "sending":
		return "Sending…"
	case "thinking":
		if f.Message != "" {
			return "Replying…"
		}
		return "Thinking…"
	}
	if f.ProposalError != "" {
		if f.ProposalPartialFailure {
			return "Some suggestions unavailable"
		}
		return "Updates unavailable"
	}
	if f.Judgment != nil {
		if f.Judgment.Status != "ready" || !slices.Contains([]string{"model", "jev"}, f.Judgment.Provider) {
			return "Connection unavailable"
		}
	} else if f.Jev.Status == "checking" {
		return "Connecting…"
	} else if f.Jev.Status != "verified" && !(f.textOnly() && f.Jev.Status == "") {
		return "Connection unavailable"
	}
	switch f.Remote.State {
	case "stale":
		return "Task updates may be out of date"
	case "unavailable":
		return "Task updates unavailable"
	case "partial":
		return "Some task updates unavailable"
	}
	if f.phase() == "working" {
		return "Working…"
	}
	return ""
}
