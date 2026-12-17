package monocular

import (
	"archive/tar"
	"compress/gzip"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	neturl "net/url"
	"os"
	"path"
	"path/filepath"
	"regexp"
	"strings"

	"github.com/cloudfoundry/stratos/src/jetstream/api"
	"github.com/cloudfoundry/stratos/src/jetstream/plugins/monocular/store"
	"github.com/labstack/echo/v5"
	yaml "go.yaml.in/yaml/v4"
)

// Local Helm Chart Cache

// A local file cache stores chart files
// We only download the files for the latest version - other versions are downloaded on demand
// Within the cache there is a folder for each endpoint (helm repository) and under each of those
// a folder for each chart with chart files in ana a digest tag file

// If there are multiple Stratos backends, then each maintains its own cache

// The Chart index is stored in the database

const digestFilename = "digest"

// deleteCacheForEndpoint will delete all cached files for the given endpoint
func (m *Monocular) deleteCacheForEndpoint(endpointID string) error {
	endpointCacheFolder := path.Join(m.CacheFolder, safeSegment(endpointID))
	return os.RemoveAll(endpointCacheFolder)
}

// cacheFolderName is the shape of the folder a cache keeps for an endpoint:
// the endpoint's GUID. Only a folder of this shape is ever removed as an
// orphan, so files an operator keeps in a shared cache location are safe.
var cacheFolderName = regexp.MustCompile(`^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$`)

// removeOrphanCacheFolders removes the cache folder of every endpoint that is
// not in registered. A folder is left behind when an endpoint is removed
// while the backend is down, or when a hub route once created one for an
// endpoint value that was never registered.
func (m *Monocular) removeOrphanCacheFolders(registered map[string]bool) {
	entries, err := os.ReadDir(m.CacheFolder)
	if err != nil {
		return
	}
	for _, e := range entries {
		if !e.IsDir() || !cacheFolderName.MatchString(e.Name()) || registered[e.Name()] {
			continue
		}
		slog.Info("removing the cache folder of an endpoint that is not registered", "endpoint", e.Name())
		if err := m.deleteCacheForEndpoint(e.Name()); err != nil {
			slog.Warn("unable to remove an orphaned cache folder", "endpoint", e.Name(), "error", err)
		}
	}
}

// cacheCharts will cache charts in the local folder cache
func (m *Monocular) cacheCharts(charts []store.ChartStoreRecord) error {
	var errorCount = 0
	slog.Debug("caching charts", "count", len(charts))
	for _, chart := range charts {
		slog.Debug("caching chart", "chart", chart.Name, "version", chart.Version)
		if err := m.cacheChart(chart); err != nil {
			errorCount++
			slog.Warn("error caching a chart",
				"chart", chart.Name, "version", chart.Version, "error", err)
		}
		if _, err := m.cacheChartIcon(chart); err != nil {
			errorCount++
			slog.Warn("error caching a chart icon",
				"chart", chart.Name, "version", chart.Version, "error", err)
		}

	}
	if errorCount > 0 {
		return errors.New("Error(s) occurred caching charts")
	}

	return nil
}

// safeSegment returns a filesystem-safe single path segment for a cache
// component. Chart names and versions originate from external Helm
// repository indexes, so they must not be able to introduce path
// separators or traversal. Any character outside [A-Za-z0-9._-] becomes
// '_', and a segment that is only dots (".", "..") collapses to "_".
func safeSegment(s string) string {
	s = strings.Map(func(r rune) rune {
		switch {
		case r >= 'a' && r <= 'z', r >= 'A' && r <= 'Z', r >= '0' && r <= '9',
			r == '-', r == '_', r == '.':
			return r
		default:
			return '_'
		}
	}, s)
	if strings.Trim(s, ".") == "" {
		return "_"
	}
	// The mapping above already removes every separator and collapses an
	// all-dot segment, so this Clean is a no-op on the value. It is here
	// because filepath.Clean("/"+s) is the shape CodeQL's path-injection
	// query recognises as a barrier; without it the query cannot see that
	// this function sanitises, and every sink downstream is reported.
	return strings.TrimPrefix(filepath.Clean("/"+s), "/")
}

// Get the cache folder path for a chart
func (m *Monocular) getChartCacheFolder(chart store.ChartStoreRecord) string {
	filename := fmt.Sprintf("%s_%s", safeSegment(chart.Name), safeSegment(chart.Version))
	return path.Join(m.CacheFolder, safeSegment(chart.EndpointID), filename)
}

// cleanCacheFiles will Clean all files in the folder for an endpoint that are not referenced by any of the charts we have for that endpoint
func (m *Monocular) cleanCacheFiles(endpointID string, allCharts []store.ChartStoreRecord) error {

	// Build map of the valid chart folder names
	validFiles := make(map[string]bool)
	for _, chart := range allCharts {
		validFiles[m.getChartCacheFolder(chart)] = true
	}

	endpointCacheFolder := path.Join(m.CacheFolder, safeSegment(endpointID))
	// Don't delete the top-level cache folder for the endpoint
	validFiles[endpointCacheFolder] = true
	errorCount := 0
	if err := filepath.Walk(endpointCacheFolder, func(path string, info os.FileInfo, err error) error {
		if err == nil && info.IsDir() {
			if _, ok := validFiles[path]; !ok {
				// Filename does not exist in the map of valid file names
				slog.Debug("deleting an unused cache folder", "folder", path)
				if err := os.RemoveAll(path); err != nil {
					slog.Error("could not delete a cache folder", "folder", path, "error", err)
					errorCount++
				}
			}
		}
		return nil
	}); err != nil {
		slog.Error("could not walk the cache folder for an endpoint",
			"endpoint", endpointID, "folder", endpointCacheFolder, "error", err)
		errorCount++
	}

	if errorCount > 0 {
		return fmt.Errorf("Error(s) occurred cleaning unused folders from the cache folder for endpoint %s", endpointID)
	}

	return nil
}

// Is there a chart digest in the given folder with the given value?
func hasDigestFile(chartCachePath, digest string) bool {
	data, err := os.ReadFile(path.Join(chartCachePath, digestFilename))
	if err == nil {
		chk := strings.TrimSpace(string(data))
		return chk == digest
	}

	return false
}

// write the chart digest to a file
func writeDigestFile(chartCachePath, digest string) error {
	return os.WriteFile(path.Join(chartCachePath, digestFilename), []byte(digest), 0644)
}

func (m *Monocular) getChartYaml(chart store.ChartStoreRecord) *ChartMetadata {
	// Cache the Chart if we don't have it already. readChartYaml below
	// returns nil if the cache is missing, so a failure here degrades rather
	// than breaks - but it should not be silent.
	if err := m.cacheChart(chart); err != nil {
		slog.Warn("could not cache the chart", "chart", chart.Name, "version", chart.Version, "error", err)
	}
	return readChartYaml(m.getChartCacheFolder(chart))
}

func readChartYaml(cacheFolder string) *ChartMetadata {
	chartCacheYamlPath := path.Join(cacheFolder, "Chart.yaml")
	if _, err := os.Stat(chartCacheYamlPath); os.IsNotExist(err) {
		return nil
	}

	// Check we can unmarshall the request
	data, err := os.ReadFile(chartCacheYamlPath)
	if err != nil {
		return nil
	}

	// Parse as yaml
	var chartYaml ChartMetadata
	err = yaml.Load(data, &chartYaml)
	if err != nil {
		return nil
	}
	return &chartYaml
}

// Get the cache file path for the chart icon. The name is fixed (it does not
// take an extension from the icon URL) so the cached file never carries a
// publisher-chosen type; the type is worked out from the bytes when serving.
func (m *Monocular) getIconCacheFile(chart store.ChartStoreRecord) string {
	return path.Join(m.getChartCacheFolder(chart), "icon")
}

// iconTypesEnvVar lists the image types accepted for chart icons
// (comma separated). Unset means the defaults below.
const iconTypesEnvVar = "HELM_ICON_CONTENT_TYPES"

const defaultIconTypes = "image/png,image/jpeg,image/gif,image/webp,image/x-icon,image/bmp,image/svg+xml"

// parseIconTypes turns the configured list into a set; an empty value gives the defaults.
func parseIconTypes(val string) map[string]bool {
	if strings.TrimSpace(val) == "" {
		val = defaultIconTypes
	}
	allowed := map[string]bool{}
	for _, t := range strings.Split(val, ",") {
		if t = strings.ToLower(strings.TrimSpace(t)); t != "" {
			allowed[t] = true
		}
	}
	return allowed
}

func (m *Monocular) allowedIconTypes() map[string]bool {
	val, _ := m.portalProxy.Env().Lookup(iconTypesEnvVar)
	return parseIconTypes(val)
}

// iconContentType works out the image type of a cached icon from its content
// and reports whether that type is in the allowed set.
func iconContentType(file string, allowed map[string]bool) (string, bool) {
	f, err := os.Open(file)
	if err != nil {
		return "", false
	}
	defer func() { _ = f.Close() }()
	buf := make([]byte, 1024)
	n, _ := io.ReadFull(f, buf)
	buf = buf[:n]
	ct := http.DetectContentType(buf)
	if !strings.HasPrefix(ct, "image/") && strings.Contains(strings.ToLower(string(buf)), "<svg") {
		ct = "image/svg+xml"
	}
	return ct, allowed[ct]
}

// serveIcon serves a cached chart icon with an explicit image type. The
// sandbox policy and nosniff stop an SVG from running script if the icon is
// opened directly rather than shown in an image element.
func (m *Monocular) serveIcon(c *echo.Context, file string) error {
	ct, ok := iconContentType(file, m.allowedIconTypes())
	if !ok {
		return sendPlaceHolderIcon(c)
	}
	h := c.Response().Header()
	h.Set("Content-Type", ct)
	h.Set("X-Content-Type-Options", "nosniff")
	h.Set("Content-Security-Policy", "sandbox; default-src 'none'; style-src 'unsafe-inline'")
	return api.ServeFile(c, file)
}

func (m *Monocular) ensureFolder(path string) error {
	if _, err := os.Stat(path); os.IsNotExist(err) {
		return os.MkdirAll(path, os.ModePerm)
	}

	return nil
}

// Cache chart
// Check to see if we already have files for the given chart - if not, download the archive
// and extract the files we need:
// Chart.yaml, README.md, values.yaml, values.schema.json
// Download the icon as well
func (m *Monocular) cacheChart(chart store.ChartStoreRecord) error {
	slog.Debug("caching a chart", "chart", chart.Name, "version", chart.Version)

	chartCachePath := m.getChartCacheFolder(chart)
	if err := m.ensureFolder(chartCachePath); err != nil {
		slog.Warn("could not create the folder for chart downloads",
			"chart", chart.Name, "version", chart.Version, "folder", chartCachePath, "error", err)
		return err
	}

	return m.cacheChartFromURL(chartCachePath, chart.Digest, chart.Name, chart.ChartURL)
}

func (m *Monocular) cacheChartFromURL(chartCachePath, digest, name, chartURL string) error {
	// Check to see if we have the same digest
	if ok := hasDigestFile(chartCachePath, digest); ok {
		slog.Debug("skipping the download, the cached archive has the same digest",
			"chart", name, "digest", digest)
		return nil
	}

	archiveFile := path.Join(chartCachePath, "chart.tgz")
	// Whatever happens next, the archive is not kept: only the extracted
	// files are used.
	defer func() { _ = os.Remove(archiveFile) }()
	if _, err := m.downloadFile(archiveFile, chartURL, m.portalProxy.Env().Int(maxChartBytesEnvVar, defaultMaxChartBytes)); err != nil {
		return fmt.Errorf("Could not download chart from: %s - %+v", chartURL, err)
	}

	sum, err := getFileChecksum(archiveFile)
	if err != nil {
		return fmt.Errorf("Could not calculate checksum for chart archive: %s - %+v", archiveFile, err)
	}

	if err := writeDigestFile(chartCachePath, sum); err != nil {
		return fmt.Errorf("Could not write chart digest file in: %s - %+v", chartCachePath, err)
	}

	// Now extract the files we need
	filenames := []string{"Chart.yaml", "README.md", "values.schema.json", "values.yaml"}
	maxFile := m.portalProxy.Env().Int(maxChartFileBytesEnvVar, defaultMaxChartFileBytes)
	if err := extractArchiveFiles(archiveFile, name, chartCachePath, filenames, maxFile); err != nil {
		return fmt.Errorf("Could not extract files from chart archive: %s - %+v", archiveFile, err)
	}

	return nil
}

// Cache a chart icon
func (m *Monocular) cacheChartIcon(chart store.ChartStoreRecord) (string, error) {
	slog.Debug("caching a chart icon", "chart", chart.Name, "version", chart.Version)
	if len(chart.IconURL) > 0 {
		slog.Debug("downloading a chart icon",
			"chart", chart.Name, "version", chart.Version, "iconURL", chart.IconURL)
		// If icon file already exists then don't download again
		iconFilePath := m.getIconCacheFile(chart)
		if _, err := os.Stat(iconFilePath); os.IsNotExist(err) {
			if err := m.ensureFolder(path.Dir(iconFilePath)); err != nil {
				const msg = "could not create the folder for the chart icon"
				slog.Error(msg, "chart", chart.Name, "version", chart.Version,
					"folder", path.Dir(iconFilePath), "error", err)
				return "", fmt.Errorf("%s: %w", msg, err)
			}
			if _, err := m.downloadFile(iconFilePath, chart.IconURL, m.portalProxy.Env().Int(maxIconBytesEnvVar, defaultMaxIconBytes)); err != nil {
				const msg = "could not download the chart icon"
				slog.Error(msg, "chart", chart.Name, "version", chart.Version,
					"iconURL", chart.IconURL, "error", err)
				_ = os.Remove(iconFilePath)
				return "", fmt.Errorf("%s: %w", msg, err)
			}
			if _, ok := iconContentType(iconFilePath, m.allowedIconTypes()); !ok {
				_ = os.Remove(iconFilePath)
				return "", fmt.Errorf("the chart icon for %s is not a supported image", chart.Name)
			}
		}
		return iconFilePath, nil
	}

	return "", nil
}

// download a file from the given url and save to the file path
// The file is removed if the download fails or is larger than maxBytes.
func (m *Monocular) downloadFile(filepath string, url string, maxBytes int64) (contentType string, err error) {
	// Get the data
	// The URL comes from the repository index, so only http(s) is allowed and
	// loopback and link-local addresses are refused.
	if u, perr := neturl.Parse(url); perr != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Host == "" {
		return "", fmt.Errorf("refusing to download from %q: not an http(s) URL", url)
	}
	httpClient := m.portalProxy.GetGuardedHttpClient(false)
	resp, err := httpClient.Get(url)
	if err != nil {
		return "", err
	}
	defer func() { _ = resp.Body.Close() }()

	if resp.StatusCode != http.StatusOK {
		return "", fmt.Errorf("Error downloading icon: %s - %d:%s", url, resp.StatusCode, resp.Status)
	}

	// Create the file
	out, err := os.Create(filepath)
	if err != nil {
		return "", err
	}
	defer func() { _ = out.Close() }()

	// Write the body to file
	defer func() {
		if err != nil {
			_ = out.Close()
			_ = os.Remove(filepath)
		}
	}()
	_, err = io.Copy(out, limitedBody(resp.Body, maxBytes))
	return resp.Header.Get("Content-Type"), err
}

func extractArchiveFiles(archivePath, chartName, downloadFolder string, filenames []string, maxFileBytes int64) error {
	// Map the filenames array into a map of path to destination file
	requiredFiles := make(map[string]string)
	requiredCount := len(filenames)
	for _, name := range filenames {
		requiredFiles[fmt.Sprintf("%s/%s", chartName, name)] = path.Join(downloadFolder, name)
	}

	f, err := os.Open(archivePath)
	if err != nil {
		slog.Error("helm archive extract: could not open the archive",
			"archive", archivePath, "chart", chartName, "error", err)
		return err
	}
	defer func() { _ = f.Close() }()

	gzf, err := gzip.NewReader(f)
	if err != nil {
		slog.Error("helm archive extract: could not open the archive as gzip",
			"archive", archivePath, "chart", chartName, "error", err)
		return err
	}

	tarReader := tar.NewReader(gzf)
	for {
		header, err := tarReader.Next()
		if err == io.EOF {
			break
		}

		if err != nil {
			slog.Error("helm archive extract: could not read the next archive entry",
				"archive", archivePath, "chart", chartName, "error", err)
			return err
		}

		name := header.Name
		switch header.Typeflag {
		case tar.TypeDir:
			continue
		case tar.TypeReg:
			// Is this a file we are looking for?
			if downloadPath, ok := requiredFiles[name]; ok {
				// Create the file
				out, err := os.Create(downloadPath)
				if err != nil {
					return err
				}
				defer func() { _ = out.Close() }()

				if _, err := io.Copy(out, limitedBody(tarReader, maxFileBytes)); err != nil {
					_ = out.Close()
					_ = os.Remove(downloadPath)
					slog.Error("helm archive extract: could not write an extracted file",
						"archive", archivePath, "chart", chartName, "file", downloadPath, "error", err)
					return err
				}

				// If we have extracted all of the files we are looking for, then return early, rather than
				// going through the rest of the files
				requiredCount--
				if requiredCount == 0 {
					return nil
				}
			}
		}
	}

	return nil
}

// get the SHA256 checksum for a file
func getFileChecksum(file string) (string, error) {
	f, err := os.Open(file)
	if err != nil {
		return "", err
	}
	defer func() { _ = f.Close() }()
	hasher := sha256.New()
	if _, err := io.Copy(hasher, f); err != nil {
		return "", err
	}

	return hex.EncodeToString(hasher.Sum(nil)), nil
}

// Is the specified file name one for the files we permit to be served up
// permittedFile reports whether name is one of the chart files that may be
// served, and returns the matching entry from the allowlist rather than the
// caller's string. Joining the returned constant means no caller-controlled
// value reaches the filesystem at all — which is both stronger than comparing
// and discarding, and visible to analysis that cannot model the comparison.
func permittedFile(name string) (string, bool) {
	filenames := []string{"Chart.yaml", "README.md", "values.schema.json", "values.yaml"}
	for _, f := range filenames {
		if f == name {
			return f, true
		}
	}

	return "", false
}

// serveChartFile serves one file of a chart's cache folder. The content is
// whatever the chart's publisher put in the archive, so the type is fixed
// here (JSON for the schema, plain text for the others) rather than guessed
// from the extension or the content.
func serveChartFile(c *echo.Context, folder, name string) error {
	contentType := echo.MIMETextPlainCharsetUTF8
	if name == "values.schema.json" {
		contentType = echo.MIMEApplicationJSON
	}
	return api.ServeFileAs(c, path.Join(folder, name), contentType)
}

func joinURL(base, name string) string {
	// Avoid double slashes
	sep := "/"
	if strings.HasSuffix(base, "/") {
		sep = ""
	}
	return fmt.Sprintf("%s%s%s", base, sep, name)
}

func makeAbsoluteChartURL(chartURL, repoURL string) string {
	// Check for relative URL
	if !strings.HasPrefix(chartURL, "http://") && !strings.HasPrefix(chartURL, "https://") {
		// Relative to the download URL
		chartURL = joinURL(repoURL, chartURL)
	}
	return chartURL
}

func urlDoesNotContainSchema(chartURL string) bool {
	return !strings.HasPrefix(chartURL, "http://") && !strings.HasPrefix(chartURL, "https://")
}
