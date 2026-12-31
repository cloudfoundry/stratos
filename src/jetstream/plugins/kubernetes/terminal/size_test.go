package terminal

import "testing"

// The browser's size arrives as unchecked JSON. A value outside uint16 used to
// wrap, so 65537 columns became 1.
func TestTerminalSizeIsLimited(t *testing.T) {
	cases := []struct {
		cols, rows int
		want       terminalSize
	}{
		{80, 24, terminalSize{Width: 80, Height: 24}},
		{-1, 0, terminalSize{Width: 1, Height: 1}},
		{65537, 1 << 20, terminalSize{Width: maxTerminalDimension, Height: maxTerminalDimension}},
	}
	for _, c := range cases {
		if got := newTerminalSize(c.cols, c.rows); got != c.want {
			t.Errorf("%d x %d: got %+v, want %+v", c.cols, c.rows, got, c.want)
		}
	}
}
