package kubernetes

import (
	"encoding/json"
	"errors"
	"testing"

	"github.com/cloudfoundry/stratos/src/jetstream/api"
)

// A failed endpoint must reach the frontend in the per-endpoint error
// shape the passthrough proxy uses, with its reason, not as a null.
func TestFailedKubeProxyResponseUsesTheProxyErrorShape(t *testing.T) {
	res := failedKubeProxyResponse("kube-1", "Could not list the Helm releases", errors.New("Kubernetes cluster unreachable"))

	if res.Endpoint != "kube-1" || res.Result != nil || res.Error == nil {
		t.Fatalf("want an error response for kube-1, got %+v", res)
	}
	got, err := json.Marshal(KubeProxyResponses{res.Endpoint: res.Error})
	if err != nil {
		t.Fatal(err)
	}
	want := `{"kube-1":{"error":{"statusCode":500,"status":"Could not list the Helm releases"},"errorResponse":"Kubernetes cluster unreachable"}}`
	if string(got) != want {
		t.Fatalf("got  %s\nwant %s", got, want)
	}
}

func runOne(f KubeProxyFunc) KubeProxyResponse {
	done := make(chan KubeProxyResponse, 1)
	runKubeProxyFunc(f, &api.ConnectedEndpoint{GUID: "kube-1"}, done)
	return <-done
}

// A panic while talking to one cluster must come back as that endpoint's
// failure; it used to end the process.
func TestProxyFuncPanicBecomesAFailureResponse(t *testing.T) {
	res := runOne(func(ep *api.ConnectedEndpoint, done chan KubeProxyResponse) {
		var rel *struct{ Info *struct{ Status string } }
		_ = rel.Info.Status
	})
	if res.Endpoint != "kube-1" || res.Error == nil || res.Error.Error.StatusCode != 500 {
		t.Fatalf("want a 500 failure for kube-1, got %+v", res)
	}
}

// A function that returns without answering must not leave the request waiting.
func TestProxyFuncWithoutAnAnswerBecomesAFailureResponse(t *testing.T) {
	res := runOne(func(ep *api.ConnectedEndpoint, done chan KubeProxyResponse) {})
	if res.Endpoint != "kube-1" || res.Error == nil {
		t.Fatalf("want a failure for kube-1, got %+v", res)
	}
}

func TestProxyFuncAnswerPassesThrough(t *testing.T) {
	res := runOne(func(ep *api.ConnectedEndpoint, done chan KubeProxyResponse) {
		done <- KubeProxyResponse{Endpoint: ep.GUID, Result: "ok"}
	})
	if res.Error != nil || res.Result != "ok" {
		t.Fatalf("want the answer unchanged, got %+v", res)
	}
}

// A panic after the answer was sent keeps that answer.
func TestProxyFuncPanicAfterAnswerKeepsTheAnswer(t *testing.T) {
	res := runOne(func(ep *api.ConnectedEndpoint, done chan KubeProxyResponse) {
		done <- KubeProxyResponse{Endpoint: ep.GUID, Result: "ok"}
		panic("late")
	})
	if res.Error != nil || res.Result != "ok" {
		t.Fatalf("want the answer, got %+v", res)
	}
}
