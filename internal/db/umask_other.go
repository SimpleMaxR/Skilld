//go:build !unix

package db

// LockDownProcessUmask is a no-op off Unix. Skilld's deploy targets are Linux and macOS.
func LockDownProcessUmask() {}
