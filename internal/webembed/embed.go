package webembed

import (
	"embed"
	"io/fs"
)

//go:embed all:dist
var embeddedDist embed.FS

// FS returns the embedded frontend rooted at its build output directory.
func FS() (fs.FS, error) {
	return fs.Sub(embeddedDist, "dist")
}
