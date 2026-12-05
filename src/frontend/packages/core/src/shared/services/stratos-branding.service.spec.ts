import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { provideZonelessChangeDetection } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';

import { StratosBrandingService, defaultTheme } from '@stratosui/theme';
import { BUILD_INFO } from '../../environments/build-info';
import { luminance } from '../../../../theme/derive-dark';

describe('StratosBrandingService', () => {
  let service: StratosBrandingService;
  let httpTestingController: HttpTestingController;

  /** Drain all pending HTTP requests (constructor fires async config loads) */
  function drainHttpRequests() {
    const pending = httpTestingController.match(() => true);
    for (const req of pending) {
      req.flush(null, { status: 404, statusText: 'Not Found' });
    }
  }

  const nextTask = () => new Promise(resolve => setTimeout(resolve));

  beforeEach(() => {
    // Clear localStorage and set current app version so checkAppVersion is a no-op
    localStorage.clear();
    localStorage.setItem('stratos-app-version', BUILD_INFO.version);

    // Every test answers both config files with 404, so the service logs its
    // fallback each time. The theme package's spec checks those lines.
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(console, 'info').mockImplementation(() => {});

    // Reset TestBed so we get a fresh service instance per test
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({
      providers: [
        provideHttpClient(),
        provideHttpClientTesting(),
        provideZonelessChangeDetection(),
        StratosBrandingService,
      ],
    });

    service = TestBed.inject(StratosBrandingService);
    httpTestingController = TestBed.inject(HttpTestingController);

    // Drain constructor HTTP requests (company-config loads)
    drainHttpRequests();
  });

  afterEach(async () => {
    // Drain any remaining async requests from the constructor's fallback chain,
    // and let it log before the console spies go.
    drainHttpRequests();
    await nextTask();
    drainHttpRequests();
    await nextTask();
    localStorage.clear();
    vi.restoreAllMocks();
  });

  // ===========================================================================
  // Layer 1+2: Initialization (constructor)
  // ===========================================================================

  describe('Layer 1+2: Initialization', () => {
    it('should create the service', () => {
      expect(service).toBeTruthy();
    });

    it('should apply defaultTheme CSS vars to document root', () => {
      const root = document.documentElement;
      expect(root.style.getPropertyValue('--color-primary')).toBe(defaultTheme.colors.primary);
      expect(root.style.getPropertyValue('--color-secondary')).toBe(defaultTheme.colors.secondary);
      expect(root.style.getPropertyValue('--nav-bg')).toBe(defaultTheme.navigation.background);
      expect(root.style.getPropertyValue('--app-bg')).toBe(defaultTheme.layout.background);
    });

    // A field's edge is the only thing that shows where to type: WCAG 1.4.11
    // asks for 3:1 against the field, in both modes.
    it('draws field edges at 3:1 or more against the field, in light and dark', () => {
      const style = document.documentElement.style;
      const edge = () => {
        const [a, b] = [luminance(style.getPropertyValue('--input-border'))!, luminance(style.getPropertyValue('--input-bg'))!];
        return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
      };
      expect(edge()).toBeGreaterThanOrEqual(3);
      service.setThemeMode('dark');
      expect(edge()).toBeGreaterThanOrEqual(3);
    });

    it('should start in light mode', () => {
      expect(service.themeMode()).toBe('light');
    });

    it('should have isDarkMode false', () => {
      expect(service.isDarkMode()).toBe(false);
    });

    it('should have userPrefsActive false', () => {
      expect(service.userPrefsActive()).toBe(false);
    });

    it('should return "Stratos" from getCompanyName()', () => {
      expect(service.getCompanyName()).toBe('Stratos');
    });

    it('should return "Stratos" from getCopyrightText()', () => {
      expect(service.getCopyrightText()).toBe('Stratos');
    });
  });

  // ===========================================================================
  // Operator-supplied URL validation (#5690)
  // ===========================================================================

  describe('operator-supplied company URLs', () => {
    it('should return undefined when no documentation URL is configured', () => {
      expect(service.getDocumentationUrl()).toBeUndefined();
    });

    it('should honour an https documentation URL', () => {
      service.updateCompanyInfo({ documentationUrl: 'https://docs.cloud.gov/' });
      expect(service.getDocumentationUrl()).toBe('https://docs.cloud.gov/');
    });

    it('should reject a plain http documentation URL', () => {
      service.updateCompanyInfo({ documentationUrl: 'http://docs.cloud.gov/' });
      expect(service.getDocumentationUrl()).toBeUndefined();
    });

    it('should reject a javascript: documentation URL', () => {
      service.updateCompanyInfo({ documentationUrl: 'javascript:alert(1)' });
      expect(service.getDocumentationUrl()).toBeUndefined();
    });

    it('should reject a data: documentation URL', () => {
      service.updateCompanyInfo({ documentationUrl: 'data:text/html,<script>alert(1)</script>' });
      expect(service.getDocumentationUrl()).toBeUndefined();
    });

    it('should reject an unparseable documentation URL', () => {
      service.updateCompanyInfo({ documentationUrl: 'not a url' });
      expect(service.getDocumentationUrl()).toBeUndefined();
    });

    it('should default the documentation target to tab', () => {
      expect(service.getDocumentationTarget()).toBe('tab');
    });

    it('should honour an explicit popup documentation target', () => {
      service.updateCompanyInfo({ documentationTarget: 'popup' });
      expect(service.getDocumentationTarget()).toBe('popup');
    });

    it('should fall back to tab for an unrecognised documentation target', () => {
      service.updateCompanyInfo({ documentationTarget: 'sidebar' as never });
      expect(service.getDocumentationTarget()).toBe('tab');
    });

    it('should default the documentation label to "documentation"', () => {
      expect(service.getDocumentationLabel()).toBe('documentation');
    });

    it('should let branding rename the documentation label', () => {
      service.updateCompanyInfo({ documentationLabel: 'the Cloud.gov handbook' });
      expect(service.getDocumentationLabel()).toBe('the Cloud.gov handbook');
    });

    it('should ignore a blank documentation label', () => {
      service.updateCompanyInfo({ documentationLabel: '   ' });
      expect(service.getDocumentationLabel()).toBe('documentation');
    });

    it('should let the user choice override the operator default', () => {
      service.updateCompanyInfo({ documentationTarget: 'tab' });
      service.setDocumentationTarget('popup');
      expect(service.getDocumentationTarget()).toBe('popup');
    });

    it('should persist the user choice for the next session', () => {
      service.setDocumentationTarget('popup');
      expect(localStorage.getItem('stratos-docs-target')).toBe('popup');
      service.setDocumentationTarget('tab');
      expect(localStorage.getItem('stratos-docs-target')).toBe('tab');
    });

    it('should apply the same validation to the company website', () => {
      service.updateCompanyInfo({ website: 'javascript:alert(1)' });
      expect(service.getCompanyWebsite()).toBeUndefined();
      service.updateCompanyInfo({ website: 'https://cloud.gov/' });
      expect(service.getCompanyWebsite()).toBe('https://cloud.gov/');
    });
  });

  // ===========================================================================
  // Layer 3: activateUserPreferences()
  // ===========================================================================

  describe('Layer 3: activateUserPreferences', () => {
    it('should use config defaults when no saved mode in localStorage', () => {
      service.activateUserPreferences();
      expect(service.themeMode()).toBe('light');
      expect(service.isDarkMode()).toBe(false);
    });

    it('should apply dark mode when localStorage has "dark"', () => {
      localStorage.setItem('stratos-theme-mode', 'dark');
      service.activateUserPreferences();
      expect(service.themeMode()).toBe('dark');
      expect(service.isDarkMode()).toBe(true);
    });

    it('should resolve system mode from media query', () => {
      localStorage.setItem('stratos-theme-mode', 'system');
      service.activateUserPreferences();
      expect(service.themeMode()).toBe('system');
      // happy-dom matchMedia defaults to not matching (light)
      expect(service.isDarkMode()).toBe(false);
    });

    it('should only activate once (second call is no-op)', () => {
      localStorage.setItem('stratos-theme-mode', 'dark');
      service.activateUserPreferences();
      expect(service.isDarkMode()).toBe(true);

      service.setThemeMode('light');
      service.activateUserPreferences(); // no-op
      expect(service.isDarkMode()).toBe(false);
      expect(service.themeMode()).toBe('light');
    });

    it('should set userPrefsActive to true after activation', () => {
      expect(service.userPrefsActive()).toBe(false);
      service.activateUserPreferences();
      expect(service.userPrefsActive()).toBe(true);
    });
  });

  // ===========================================================================
  // Theme mode switching
  // ===========================================================================

  describe('Theme mode switching', () => {
    it('setThemeMode("dark") should set isDarkMode to true', () => {
      service.setThemeMode('dark');
      expect(service.isDarkMode()).toBe(true);
    });

    it('setThemeMode("light") should set isDarkMode to false', () => {
      service.setThemeMode('dark');
      service.setThemeMode('light');
      expect(service.isDarkMode()).toBe(false);
    });

    it('toggleTheme() should flip between light and dark', () => {
      expect(service.isDarkMode()).toBe(false);
      service.toggleTheme();
      expect(service.isDarkMode()).toBe(true);
      service.toggleTheme();
      expect(service.isDarkMode()).toBe(false);
    });

    it('setThemeMode should persist to localStorage', () => {
      service.setThemeMode('dark');
      expect(localStorage.getItem('stratos-theme-mode')).toBe('dark');
    });

    it('setThemeMode("dark") should add dark class to body', () => {
      service.setThemeMode('dark');
      expect(document.body.classList.contains('dark-theme')).toBe(true);
      expect(document.documentElement.classList.contains('dark')).toBe(true);
    });

    it('setThemeMode("light") should remove dark class from body', () => {
      service.setThemeMode('dark');
      service.setThemeMode('light');
      expect(document.body.classList.contains('dark-theme')).toBe(false);
      expect(document.documentElement.classList.contains('dark')).toBe(false);
    });
  });

  // ===========================================================================
  // Layer 4: Page Preference Defaults
  // ===========================================================================

  describe('Layer 4: Page preference defaults', () => {
    it('getDefaultPageSize() should return 9', () => {
      expect(service.getDefaultPageSize()).toBe(9);
    });

    it('getDefaultViewMode() should return "cards"', () => {
      expect(service.getDefaultViewMode()).toBe('cards');
    });

    it('getDefaultSortDirection() should return "asc"', () => {
      expect(service.getDefaultSortDirection()).toBe('asc');
    });

    it('getDefaultSidebarOpen() should return true', () => {
      expect(service.getDefaultSidebarOpen()).toBe(true);
    });

    it('getDefaultPollingEnabled() should return true', () => {
      expect(service.getDefaultPollingEnabled()).toBe(true);
    });
  });

  // ===========================================================================
  // Company branding
  // ===========================================================================

  describe('Company branding', () => {
    it('setCompanyBranding() should update theme branding signal', () => {
      service.setCompanyBranding({ companyName: 'Acme Corp' });
      expect(service.theme().branding.companyName).toBe('Acme Corp');
    });

    it('setCompanyBranding() should persist to localStorage', () => {
      service.setCompanyBranding({ companyName: 'Acme Corp' });
      const stored = localStorage.getItem('stratos-branding');
      expect(stored).toBeTruthy();
      const parsed = JSON.parse(stored!);
      expect(parsed.branding.companyName).toBe('Acme Corp');
    });

    it('custom branding should survive dark/light mode switches', () => {
      service.setCompanyBranding({ companyName: 'Acme Corp' });
      expect(service.theme().branding.companyName).toBe('Acme Corp');

      service.setThemeMode('dark');
      expect(service.theme().branding.companyName).toBe('Acme Corp');

      service.setThemeMode('light');
      expect(service.theme().branding.companyName).toBe('Acme Corp');
    });

    it('resetTheme() should clear custom branding', () => {
      service.setCompanyBranding({ companyName: 'Acme Corp' });
      expect(service.theme().branding.companyName).toBe('Acme Corp');

      service.resetTheme();
      expect(service.theme().branding.companyName).toBe(defaultTheme.branding.companyName);
      expect(localStorage.getItem('stratos-branding')).toBeNull();
    });
  });

  // ===========================================================================
  // Theme utility methods
  // ===========================================================================

  describe('Theme utility methods', () => {
    it('getPrimaryColor() should return the current primary color', () => {
      expect(service.getPrimaryColor()).toBe(defaultTheme.colors.primary);
    });

    it('getNavBackground() should return navigation background', () => {
      expect(service.getNavBackground()).toBe(defaultTheme.navigation.background);
    });

    it('getBrandingInfo() should return branding from current theme', () => {
      const branding = service.getBrandingInfo();
      expect(branding.companyName).toBe('Stratos');
      expect(branding.loginTitle).toBe('Stratos Console');
    });

    it('exportTheme() should return valid JSON', () => {
      const json = service.exportTheme();
      const parsed = JSON.parse(json);
      expect(parsed.colors.primary).toBe(defaultTheme.colors.primary);
    });

    it('importTheme() should apply a valid theme', () => {
      const customTheme = { ...defaultTheme, colors: { ...defaultTheme.colors, primary: '#ff0000' } };
      const result = service.importTheme(JSON.stringify(customTheme));
      expect(result).toBe(true);
      expect(service.getPrimaryColor()).toBe('#ff0000');
    });

    it('importTheme() should return false for invalid JSON', () => {
      vi.spyOn(console, 'error').mockImplementation(() => {});
      const result = service.importTheme('not valid json');
      expect(result).toBe(false);
      expect(console.error).toHaveBeenCalledWith('Invalid theme JSON', expect.any(SyntaxError));
    });
  });

  // ===========================================================================
  // App version check
  // ===========================================================================

  describe('App version check', () => {
    it('should store current app version', () => {
      expect(localStorage.getItem('stratos-app-version')).toBe(BUILD_INFO.version);
    });
  });
});
