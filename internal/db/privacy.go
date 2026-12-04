package db

import (
	"fmt"
	"os"
	"path/filepath"
)

// PreparePrivateDir creates dir (if needed) and forces mode 0700.
// Skill bodies, bearer tokens, and backups live under this directory.
func PreparePrivateDir(dir string) error {
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return fmt.Errorf("create private dir %s: %w", dir, err)
	}
	if err := os.Chmod(dir, 0o700); err != nil {
		return fmt.Errorf("chmod private dir %s: %w", dir, err)
	}
	return nil
}

// TightenDBFiles forces the SQLite database and its WAL/SHM sidecars to 0600.
// Missing sidecars are ignored. SQLite creates the main file as 0644 before
// applying the process umask, so callers must not rely on umask alone.
func TightenDBFiles(dbPath string) error {
	for _, path := range []string{dbPath, dbPath + "-wal", dbPath + "-shm"} {
		info, err := os.Stat(path)
		if err != nil {
			if os.IsNotExist(err) {
				continue
			}
			return fmt.Errorf("stat %s: %w", path, err)
		}
		if info.IsDir() {
			continue
		}
		if err := os.Chmod(path, 0o600); err != nil {
			return fmt.Errorf("chmod %s: %w", path, err)
		}
	}
	return nil
}

// TightenPrivateFile forces an existing file to 0600.
func TightenPrivateFile(path string) error {
	info, err := os.Stat(path)
	if err != nil {
		return err
	}
	if info.IsDir() {
		return fmt.Errorf("%s is a directory", path)
	}
	if err := os.Chmod(path, 0o600); err != nil {
		return fmt.Errorf("chmod %s: %w", filepath.Base(path), err)
	}
	return nil
}
