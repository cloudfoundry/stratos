package api

import "testing"

func TestHasScopeIsExact(t *testing.T) {
	scopes := []string{"openid", "stratos.admin.readonly", "x.stratos.admin"}
	if HasScope(scopes, "stratos.admin") {
		t.Fatal("a name that only contains the scope must not match")
	}
	if !HasScope(append(scopes, "stratos.admin"), "stratos.admin") {
		t.Fatal("the exact scope must match")
	}
	if HasScope([]string{""}, "") {
		t.Fatal("an empty wanted scope must never match")
	}
}

func TestIsConsoleAdminList(t *testing.T) {
	if !IsConsoleAdmin([]string{"b"}, "a, b") || !IsConsoleAdmin([]string{"a"}, "a,b") {
		t.Fatal("any entry of the list must match")
	}
	if IsConsoleAdmin([]string{"ab"}, "a,b") || IsConsoleAdmin(nil, "a") || IsConsoleAdmin([]string{"a"}, "") {
		t.Fatal("unexpected match")
	}
}

func TestReadOnlyCFAdminCountsOnPurpose(t *testing.T) {
	ro := []string{CFAdminReadOnlyScope}
	if !IsCFAdmin(ro, CFAdminScope) || !IsConsoleAdmin(ro, CFAdminScope) {
		t.Fatal("a read-only Cloud Foundry admin is an admin")
	}
	if IsConsoleAdmin(ro, "stratos.admin") {
		t.Fatal("read-only admin must not count for another admin scope")
	}
	if IsCFAdmin([]string{"cloud_controller.admin_other"}, CFAdminScope) {
		t.Fatal("a longer name must not match")
	}
}
