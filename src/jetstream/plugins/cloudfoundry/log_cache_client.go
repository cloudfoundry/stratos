package cloudfoundry

import "net/http"

type LogCacheHttpClient struct {
	httpClient  *http.Client
	accessToken func() string
}

// NewLogCacheHttpClient sends each log-cache request through httpClient
// (the endpoint's TLS settings) with the current access token.
func NewLogCacheHttpClient(httpClient *http.Client, accessToken func() string) *LogCacheHttpClient {
	return &LogCacheHttpClient{
		httpClient:  httpClient,
		accessToken: accessToken,
	}
}

func (c *LogCacheHttpClient) Do(req *http.Request) (*http.Response, error) {
	req.Header.Set("Authorization", c.accessToken())
	return c.httpClient.Do(req)
}
