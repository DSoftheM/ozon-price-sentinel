// Price Sentinel's optional native updater only accepts signed stable releases
// from the project's repository. Chrome starts it on demand.
package main

import (
	"archive/zip"
	"bytes"
	"crypto/ed25519"
	"crypto/sha256"
	"crypto/x509"
	_ "embed"
	"encoding/binary"
	"encoding/json"
	"encoding/pem"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"runtime"
	"slices"
	"sort"
	"strconv"
	"strings"
	"time"
)

//go:embed release-public.pem
var publicPEM []byte

const host = "local.pricesentinel_updates"
const project = "https://github.com/DSoftheM/ozon-price-sentinel/releases/download/"
const maxArchive = 64 << 20

var versionRE = regexp.MustCompile(`^(0|[1-9][0-9]{0,4})(\.(0|[1-9][0-9]{0,4})){1,3}$`)
var idRE = regexp.MustCompile(`^[a-p]{32}$`)

type config struct{ Root, ID string }
type manifest struct {
	Name, Version, Key string
	ManifestVersion    int `json:"manifest_version"`
}

func check(err error) {
	if err != nil {
		panic(err)
	}
}
func must[T any](v T, err error) T { check(err); return v }
func require(ok bool, message string) {
	if !ok {
		panic(errors.New(message))
	}
}
func readManifest(path string) manifest {
	var m manifest
	check(json.Unmarshal(must(os.ReadFile(path)), &m))
	require(m.Name == "Ozon Price Sentinel" && m.ManifestVersion == 3 && versionRE.MatchString(m.Version), "unexpected extension")
	return m
}
func configDir() string { return filepath.Join(must(os.UserConfigDir()), "PriceSentinelUpdater") }
func install(id string) {
	require(idRE.MatchString(id), "Enter the 32-letter extension ID from Settings.")
	exe := must(os.Executable())
	root := filepath.Dir(filepath.Dir(filepath.Dir(exe))) // extension/updater/bin/executable
	readManifest(filepath.Join(root, "manifest.json"))
	dir := configDir()
	check(os.MkdirAll(dir, 0700))
	name := "price-sentinel-updater"
	if runtime.GOOS == "windows" {
		name += ".exe"
	}
	dest := filepath.Join(dir, name)
	check(os.WriteFile(dest, must(os.ReadFile(exe)), 0700))
	check(os.WriteFile(filepath.Join(dir, "config.json"), must(json.Marshal(config{root, id})), 0600))
	descriptor := map[string]any{"name": host, "description": "Price Sentinel signed release updater", "type": "stdio", "path": dest, "allowed_origins": []string{"chrome-extension://" + id + "/"}}
	descriptorDir := dir
	if runtime.GOOS == "darwin" {
		descriptorDir = filepath.Join(must(os.UserHomeDir()), "Library/Application Support/Google/Chrome/NativeMessagingHosts")
	}
	check(os.MkdirAll(descriptorDir, 0700))
	path := filepath.Join(descriptorDir, host+".json")
	check(os.WriteFile(path, must(json.Marshal(descriptor)), 0600))
	if runtime.GOOS == "windows" {
		check(exec.Command("reg.exe", "add", `HKCU\Software\Google\Chrome\NativeMessagingHosts\`+host, "/ve", "/t", "REG_SZ", "/d", path, "/f").Run())
	}
}
func fetch(url string, limit int64) []byte {
	client := http.Client{Timeout: 90 * time.Second}
	res := must(client.Get(url))
	defer res.Body.Close()
	require(res.StatusCode == 200, "release asset unavailable")
	data := must(io.ReadAll(io.LimitReader(res.Body, limit+1)))
	require(int64(len(data)) <= limit, "release exceeds size limit")
	return data
}
func compare(a, b string) int {
	var x, y [4]int
	for i, s := range strings.Split(a, ".") {
		x[i] = must(strconv.Atoi(s))
	}
	for i, s := range strings.Split(b, ".") {
		y[i] = must(strconv.Atoi(s))
	}
	return slices.Compare(x[:], y[:])
}
func runtimeFile(path string) bool {
	switch path {
	case "manifest.json", "dashboard.html", "options.html", "popup.html":
		return true
	}
	for _, prefix := range []string{"src/", "icons/", "vendor/"} {
		if strings.HasPrefix(path, prefix) {
			return true
		}
	}
	return false
}
func apply(root, version string, data, sig []byte) {
	digest := sha256.Sum256(data)
	block, _ := pem.Decode(publicPEM)
	key := must(x509.ParsePKIXPublicKey(block.Bytes)).(ed25519.PublicKey)
	require(ed25519.Verify(key, digest[:], sig), "invalid release signature")
	archive := must(zip.NewReader(bytes.NewReader(data), int64(len(data))))
	stage := must(os.MkdirTemp(root, ".sentinel-update-"))
	defer os.RemoveAll(stage)
	safe := must(os.OpenRoot(root))
	defer safe.Close()
	paths := []string{}
	total := uint64(0)
	for _, entry := range archive.File {
		if entry.FileInfo().IsDir() || !runtimeFile(entry.Name) {
			continue
		}
		path := must(filepath.Localize(entry.Name))
		require(entry.Mode().IsRegular() && entry.UncompressedSize64 <= maxArchive, "invalid archive entry")
		total += entry.UncompressedSize64
		require(total <= maxArchive, "oversized package")
		target := filepath.Join(stage, "new", path)
		check(os.MkdirAll(filepath.Dir(target), 0700))
		func() {
			in := must(entry.Open())
			defer in.Close()
			f := must(os.OpenFile(target, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0600))
			defer f.Close()
			_, err := io.Copy(f, in)
			check(err)
			check(f.Sync())
		}()
		paths = append(paths, path)
	}
	current := readManifest(filepath.Join(root, "manifest.json"))
	next := readManifest(filepath.Join(stage, "new", "manifest.json"))
	require(next.Version == version && current.Key == next.Key && compare(next.Version, current.Version) > 0, "invalid version or extension identity")
	for _, p := range []string{"dashboard.html", "options.html", "popup.html", filepath.Join("src", "background.js")} {
		require(slices.Contains(paths, p), "incomplete release")
	}
	// Switch the manifest last. Keep displaced files for rollback on a failed rename.
	sort.SliceStable(paths, func(i, j int) bool { return paths[j] == "manifest.json" && paths[i] != "manifest.json" })
	type change struct {
		path, backup string
		installed    bool
	}
	changes := []change{}
	complete := false
	defer func() {
		if !complete {
			for i := len(changes) - 1; i >= 0; i-- {
				c := changes[i]
				if c.installed {
					_ = safe.Remove(c.path)
				}
				if c.backup != "" {
					check(safe.Rename(c.backup, c.path))
				}
			}
		}
	}()
	for _, p := range paths {
		check(safe.MkdirAll(filepath.Dir(p), 0700))
		old, err := safe.Lstat(p)
		backup := ""
		if err == nil {
			require(old.Mode().IsRegular(), "unexpected destination")
			backup = filepath.Join(filepath.Base(stage), "old", p)
			check(safe.MkdirAll(filepath.Dir(backup), 0700))
			check(safe.Rename(p, backup))
		} else if !os.IsNotExist(err) {
			check(err)
		}
		changes = append(changes, change{path: p, backup: backup})
		check(safe.Rename(filepath.Join(filepath.Base(stage), "new", p), p))
		changes[len(changes)-1].installed = true
	}
	complete = true
}
func handle() (reply map[string]any) {
	defer func() {
		if recover() != nil {
			reply = map[string]any{"ok": false}
		}
	}()
	var cfg config
	check(json.Unmarshal(must(os.ReadFile(filepath.Join(configDir(), "config.json"))), &cfg))
	require(len(os.Args) > 1 && os.Args[1] == "chrome-extension://"+cfg.ID+"/", "unexpected caller")
	var size uint32
	check(binary.Read(os.Stdin, binary.LittleEndian, &size))
	require(size < 4096, "invalid message")
	raw := make([]byte, size)
	_, err := io.ReadFull(os.Stdin, raw)
	check(err)
	var req struct{ Cmd, Tag string }
	check(json.Unmarshal(raw, &req))
	current := readManifest(filepath.Join(cfg.Root, "manifest.json"))
	if req.Cmd == "status" {
		return map[string]any{"ok": true, "version": current.Version}
	}
	v := strings.TrimPrefix(req.Tag, "v")
	require(req.Cmd == "install" && versionRE.MatchString(v), "invalid request")
	if v == current.Version {
		return map[string]any{"ok": true, "version": v}
	}
	require(compare(v, current.Version) > 0, "older release")
	url := project + req.Tag + "/Ozon-Price-Sentinel-" + v + ".zip"
	sig := fetch(url+".sig", ed25519.SignatureSize)
	apply(cfg.Root, v, fetch(url, maxArchive), sig)
	return map[string]any{"ok": true, "version": v}
}
func main() {
	if len(os.Args) == 3 && os.Args[1] == "register" {
		defer func() {
			if e := recover(); e != nil {
				fmt.Fprintln(os.Stderr, e)
				os.Exit(1)
			}
		}()
		install(os.Args[2])
		fmt.Println("Updater registered.")
		return
	}
	out := must(json.Marshal(handle()))
	check(binary.Write(os.Stdout, binary.LittleEndian, uint32(len(out))))
	_, err := os.Stdout.Write(out)
	check(err)
}
