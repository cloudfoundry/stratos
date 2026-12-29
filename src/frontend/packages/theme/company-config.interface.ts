export interface CompanyConfig {
  // Company branding
  company: {
    name: string;
    displayName?: string;  // Shown in nav/title — falls back to name
    website?: string;
    supportUrl?: string;  // Where to ask for help; used before supportEmail
    supportEmail?: string;
    documentationUrl?: string;  // Operator docs, opened from the page header
    documentationTarget?: 'tab' | 'popup';  // How to open it; defaults to 'tab'
    documentationLabel?: string;  // Name used in the link's tooltip; defaults to 'documentation'
  };

  // Logo customization
  logos: {
    main: string;           // Main logo for login page and headers
    navigation: string;     // Logo for navigation bar
    navigationIcon: string; // Icon-only logo for collapsed nav
    favicon: string;        // Browser favicon
    loginBackground?: string; // Custom login background image
  };

  // Color scheme customization
  theme: {
    primary: string;        // Primary brand color
    secondary: string;      // Secondary brand color
    accent: string;         // Accent color
    success: string;        // Success status color
    warning: string;        // Warning status color
    danger: string;         // Error/danger color
    info: string;           // Info color
  };

  // Navigation customization
  navigation: {
    background: string;     // Navigation background color
    text: string;           // Navigation text color
    hover: string;          // Navigation hover effect color
    active: string;         // Active navigation item color
  };

  // Layout customization
  layout: {
    background: string;     // App background color
    text: string;           // Primary text color
    headerBackground: string; // Header background color
    headerText: string;     // Header text color
  };

  // Login page customization
  login: {
    title: string;          // Login page title
    subtitle?: string;      // Login page subtitle
    showLogo: boolean;      // Whether to show logo on login
    showTitle: boolean;     // Whether to show title on login
    backgroundColor?: string; // Login page background color
    cardBackground?: string;  // Login card background color
    customMessage?: string;   // Custom message on login page
    inputBackground?: string; // Login input background (scoped to login card)
    inputBorder?: string;     // Login input border color (scoped to login card)
  };

  // Footer/copyright
  footer: {
    copyright?: string;     // Copyright text
    additionalInfo?: string; // Additional footer information
  };

  // Debug affordances — troubleshooting UI kept out of normal deployments
  debug?: {
    showAllMenuItemsToggle?: boolean; // Reveal the side-nav "Show all menu items" checkbox
    logThemeChanges?: boolean; // Log each theme and mode change to the browser console
  };

  // Deployment defaults — overridden by user/page preferences once set
  defaults?: {
    // User preference defaults (Layer 3)
    themeMode?: 'light' | 'dark' | 'system';
    sidebarOpen?: boolean;
    sidebarPinned?: boolean;
    pollingEnabled?: boolean;
    sessionTimeout?: boolean;
    gravatarEnabled?: boolean;

    // Page preference defaults (Layer 4)
    pageSize?: number;
    pageSizeCards?: number[];
    pageSizeTable?: number[];
    viewMode?: 'table' | 'cards';
    sortDirection?: 'asc' | 'desc';
  };
}