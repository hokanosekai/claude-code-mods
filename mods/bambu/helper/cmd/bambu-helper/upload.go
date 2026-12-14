package main

import (
	"context"
	"errors"
	"io"
	"net"

	"github.com/hokanosekai/claude-code-mods/mods/bambu/helper/internal/ftps"
	"github.com/hokanosekai/claude-code-mods/mods/bambu/helper/internal/tlsbambu"
)

// noUpload is the uploader of a helper with no printer configured.
func noUpload(context.Context, string, io.Reader, int64, func(int64)) error {
	return errors.New("no printer is configured")
}

// ftpsUploader (assignable to actions.Uploader) stores a file on the printer: implicit FTPS on port 990, user bblp, the access code as password.
// The TLS check is the same as MQTT's (embedded CA, CN = serial). The access code never leaves this closure.
func ftpsUploader(c config) func(ctx context.Context, name string, r io.Reader, size int64, progress func(sent int64)) error {
	return func(ctx context.Context, name string, r io.Reader, size int64, progress func(int64)) error {
		pool, err := tlsbambu.BambuPool()
		if err != nil {
			return err
		}
		cfg, err := tlsbambu.Config(c.serial, pool)
		if err != nil {
			return err
		}
		cl, err := ftps.Dial(ctx, ftps.Options{Addr: net.JoinHostPort(c.host, "990"), User: "bblp", Password: c.code, TLS: cfg, ServerName: c.serial})
		if err != nil {
			return err
		}
		defer cl.Close()
		return cl.Store(ctx, name, r, size, progress)
	}
}
