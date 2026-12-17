package api

import "strings"

// CFAdminScope is the scope Cloud Foundry gives its administrators.
const CFAdminScope = "cloud_controller.admin"

// CFAdminReadOnlyScope is the scope Cloud Foundry gives its read-only
// administrators.
const CFAdminReadOnlyScope = "cloud_controller.admin_read_only"

// SplitScopeList splits a configured or OAuth scope list (separated by
// commas and/or white space) into its entries.
func SplitScopeList(list string) []string {
	return strings.FieldsFunc(list, func(r rune) bool {
		return r == ',' || r == ' ' || r == '\t' || r == '\n' || r == '\r'
	})
}

// HasScope reports whether scopes holds one entry that equals one of the
// wanted names exactly. An empty wanted name never matches.
func HasScope(scopes []string, wanted ...string) bool {
	for _, w := range wanted {
		if w == "" {
			continue
		}
		for _, s := range scopes {
			if s == w {
				return true
			}
		}
	}
	return false
}

// IsCFAdmin reports whether scopes make the user a Cloud Foundry
// administrator. identifier is the configured admin scope.
//
// A read-only Cloud Foundry administrator counts as an administrator on
// purpose: Stratos has always treated that scope as an administrator, and the
// write checks that use this helper rely on Cloud Foundry itself to refuse
// what a read-only administrator may not do.
func IsCFAdmin(scopes []string, identifier string) bool {
	if HasScope(scopes, identifier) {
		return true
	}
	return identifier == CFAdminScope && HasScope(scopes, CFAdminReadOnlyScope)
}

// IsConsoleAdmin reports whether scopes make the user a Stratos
// administrator. adminScope is the configured CONSOLE_ADMIN_SCOPE: one scope
// or a list of scopes separated by commas or white space. Each entry must
// match a scope exactly. When the list names the Cloud Foundry admin scope the
// read-only administrator scope is accepted too, on purpose (see IsCFAdmin).
func IsConsoleAdmin(scopes []string, adminScope string) bool {
	for _, wanted := range SplitScopeList(adminScope) {
		if IsCFAdmin(scopes, wanted) {
			return true
		}
	}
	return false
}
