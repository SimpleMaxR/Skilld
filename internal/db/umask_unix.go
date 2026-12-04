//go:build unix

package db

import "syscall"

// LockDownProcessUmask makes later files created by this process (SQLite WAL/SHM
// included) owner-readable only. It does not change files that already exist.
func LockDownProcessUmask() {
	syscall.Umask(0o077)
}
