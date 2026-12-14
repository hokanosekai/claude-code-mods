// Package ftps is a minimal implicit-FTPS client for the printer's storage: port 990, user bblp, the access code as
// password, TLS from the first byte, and the control channel's TLS session reused on every data channel (the printer
// refuses a data connection that does not resume it). It only stores files: no listing, no reading, no deleting.
//
// A failed or partial upload leaves its bambu-<hex>.3mf on the printer's storage: the client never deletes, by design
// (it holds no delete command at all). The user removes such a file from the printer's screen.
package ftps

import (
	"context"
	"crypto/tls"
	"errors"
	"fmt"
	"io"
	"net"
	"net/textproto"
	"regexp"
	"strconv"
	"strings"
	"time"
)

// Options are the connection settings. TLS comes from tlsbambu.Config: chain and CN are verified there.
type Options struct {
	Addr     string // host:990
	User     string // bblp
	Password string // the access code: never logged, never in an error text
	TLS      *tls.Config
	// ServerName is what both channels present as the TLS server name, so the client session cache uses one key
	// for the control and the data connection (otherwise the key is the remote address, which differs by port).
	ServerName string
	Timeout    time.Duration // per network step; default 15 s
}

// Client is one logged-in control connection.
type Client struct {
	o    Options
	conn net.Conn
	tp   *textproto.Conn
	cfg  *tls.Config
	stop func() bool // detaches the context watcher of the control connection
}

// ErrFTPS prefixes every error of this package. No error text carries the password.
var ErrFTPS = errors.New("ftps")

func (o *Options) timeout() time.Duration {
	if o.Timeout > 0 {
		return o.Timeout
	}
	return 15 * time.Second
}

// Dial connects, completes the TLS handshake first (implicit FTPS), reads the greeting and logs in.
func Dial(ctx context.Context, o Options) (*Client, error) {
	if o.TLS == nil {
		return nil, fmt.Errorf("%w: no TLS config", ErrFTPS)
	}
	cfg := o.TLS.Clone()
	cfg.ServerName = o.ServerName
	cfg.ClientSessionCache = tls.NewLRUClientSessionCache(4)
	d := net.Dialer{Timeout: o.timeout()}
	raw, err := d.DialContext(ctx, "tcp", o.Addr)
	if err != nil {
		return nil, fmt.Errorf("%w: connect: %v", ErrFTPS, err)
	}
	tc := tls.Client(raw, cfg)
	_ = tc.SetDeadline(time.Now().Add(o.timeout()))
	if err := tc.HandshakeContext(ctx); err != nil {
		raw.Close()
		return nil, fmt.Errorf("%w: tls: %w", ErrFTPS, err)
	}
	c := &Client{o: o, conn: tc, tp: textproto.NewConn(tc), cfg: cfg}
	// A cancelled context closes the connection at once, even in the middle of a blocking read or write.
	c.stop = context.AfterFunc(ctx, func() { _ = tc.Close() })
	if _, _, err := c.tp.ReadResponse(220); err != nil {
		c.Close()
		return nil, fmt.Errorf("%w: greeting: %v", ErrFTPS, err)
	}
	// The greeting was read through the connection: TLS 1.3 hands the session ticket over while reading.
	if _, err := c.cmd(331, "USER %s", o.User); err != nil {
		c.Close()
		return nil, err
	}
	if _, err := c.cmd(230, "PASS %s", o.Password); err != nil {
		c.Close()
		return nil, errors.New("ftps: login refused")
	}
	for _, s := range []struct {
		code int
		cmd  string
	}{{200, "PBSZ 0"}, {200, "PROT P"}, {200, "TYPE I"}} {
		if _, err := c.cmd(s.code, "%s", s.cmd); err != nil {
			c.Close()
			return nil, err
		}
	}
	return c, nil
}

func (c *Client) cmd(expect int, format string, a ...any) (string, error) {
	_ = c.conn.SetDeadline(time.Now().Add(c.o.timeout()))
	if err := c.tp.PrintfLine(format, a...); err != nil {
		return "", fmt.Errorf("%w: write: %v", ErrFTPS, err)
	}
	_, msg, err := c.tp.ReadResponse(expect)
	if err != nil {
		// The command's own text is never echoed: PASS carries the access code.
		return "", fmt.Errorf("%w: unexpected answer (want %d): %v", ErrFTPS, expect, err)
	}
	return msg, nil
}

var pasvRe = regexp.MustCompile(`(\d{1,3}),(\d{1,3}),(\d{1,3}),(\d{1,3}),(\d{1,3}),(\d{1,3})`)

// dataPort reads the port of a 227 answer. The address in it is ignored: the data connection goes to the host
// the control connection already reached, never to an address the server names (no bounce to another machine).
func dataPort(msg string) (int, error) {
	m := pasvRe.FindStringSubmatch(msg)
	if m == nil {
		return 0, errors.New("ftps: unreadable PASV answer")
	}
	hi, _ := strconv.Atoi(m[5])
	lo, _ := strconv.Atoi(m[6])
	if hi > 255 || lo > 255 || hi*256+lo < 1024 {
		return 0, errors.New("ftps: bad PASV port") // a privileged port is never a data port
	}
	return hi*256 + lo, nil
}

// Store uploads r (size bytes) as name. name must be a plain file name. progress is called with the bytes sent so far.
func (c *Client) Store(ctx context.Context, name string, r io.Reader, size int64, progress func(sent int64)) error {
	if !validName(name) {
		return errors.New("ftps: bad file name")
	}
	msg, err := c.cmd(227, "PASV")
	if err != nil {
		return err
	}
	port, err := dataPort(msg)
	if err != nil {
		return err
	}
	host, _, err := net.SplitHostPort(c.o.Addr)
	if err != nil {
		return errors.New("ftps: bad address")
	}
	d := net.Dialer{Timeout: c.o.timeout()}
	raw, err := d.DialContext(ctx, "tcp", net.JoinHostPort(host, strconv.Itoa(port)))
	if err != nil {
		return fmt.Errorf("%w: data connect: %v", ErrFTPS, err)
	}
	dc := tls.Client(raw, c.cfg) // same config, same session cache, same server name: the session is resumed
	defer dc.Close()
	stopData := context.AfterFunc(ctx, func() { _ = dc.Close() })
	defer stopData()
	// STOR first: some servers only start the data handshake once the command is in.
	_ = c.conn.SetDeadline(time.Now().Add(c.o.timeout()))
	if err := c.tp.PrintfLine("STOR %s", name); err != nil {
		return fmt.Errorf("%w: write: %v", ErrFTPS, err)
	}
	_ = dc.SetDeadline(time.Now().Add(c.o.timeout()))
	if err := dc.HandshakeContext(ctx); err != nil {
		return fmt.Errorf("%w: data tls: %w", ErrFTPS, err)
	}
	if !dc.ConnectionState().DidResume {
		return errors.New("ftps: the data channel did not resume the control session")
	}
	if _, _, err := c.tp.ReadResponse(150); err != nil {
		return fmt.Errorf("%w: STOR refused: %v", ErrFTPS, err)
	}
	var sent int64
	buf := make([]byte, 64<<10)
	for {
		if err := ctx.Err(); err != nil {
			return err
		}
		n, rerr := r.Read(buf)
		if n > 0 {
			_ = dc.SetWriteDeadline(time.Now().Add(c.o.timeout()))
			if _, err := dc.Write(buf[:n]); err != nil {
				return fmt.Errorf("%w: upload: %v", ErrFTPS, err)
			}
			sent += int64(n)
			if progress != nil {
				progress(sent)
			}
		}
		if rerr == io.EOF {
			break
		}
		if rerr != nil {
			return rerr
		}
	}
	if sent != size {
		return fmt.Errorf("ftps: sent %d bytes, expected %d", sent, size)
	}
	// The printer sends 226 only once the data connection is fully closed (TCP FIN), not on a TLS close_notify alone
	// (CloseWrite): measured on a P1S, the 226 never came and the read timed out. Close it completely first.
	_ = dc.Close()
	_ = c.conn.SetDeadline(time.Now().Add(c.o.timeout()))
	if _, _, err := c.tp.ReadResponse(226); err != nil {
		return fmt.Errorf("%w: transfer not confirmed: %v", ErrFTPS, err)
	}
	// The printer's own idea of the stored size must match what was sent. A printer that does not answer SIZE
	// (n < 0) is not a failure: the transfer was confirmed.
	if n, err := c.Size(name); err == nil && n >= 0 && n != sent {
		return fmt.Errorf("ftps: the printer stored %d bytes, %d were sent", n, sent)
	}
	return nil
}

// Size asks the printer for the size of a stored file (SIZE), -1 when it does not know the command.
func (c *Client) Size(name string) (int64, error) {
	if !validName(name) {
		return 0, errors.New("ftps: bad file name")
	}
	msg, err := c.cmd(213, "SIZE %s", name)
	if err != nil {
		return -1, err
	}
	n, err := strconv.ParseInt(strings.TrimSpace(msg), 10, 64)
	if err != nil {
		return -1, errors.New("ftps: unreadable SIZE answer")
	}
	return n, nil
}

func (c *Client) Close() error {
	if c.stop != nil {
		c.stop()
	}
	_ = c.conn.SetDeadline(time.Now().Add(2 * time.Second))
	_ = c.tp.PrintfLine("QUIT")
	return c.tp.Close()
}

// validName: a plain file name of the kind the helper itself generates.
func validName(s string) bool {
	if s == "" || len(s) > 64 {
		return false
	}
	for i := 0; i < len(s); i++ {
		c := s[i]
		if !(c >= '0' && c <= '9' || c >= 'A' && c <= 'Z' || c >= 'a' && c <= 'z' || c == '.' || c == '-' || c == '_') {
			return false
		}
	}
	return s[0] != '.'
}
