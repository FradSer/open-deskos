package assets

import (
	s "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"
)

// CustomAppearance identifies an optional theme. System has no override.
var CustomAppearance = ui.NewThemeKey[string]()

// HasCustomAppearance reports whether the current view uses an optional theme.
func HasCustomAppearance() bool {
	_, ok := CustomAppearance.Lookup(ui.Current().Theme())
	return ok
}

// CustomStyle applies constant attributes only while an optional theme is active.
func CustomStyle(attrs ...s.Attr) s.Attr {
	return s.When(HasCustomAppearance, attrs...)
}
