# Replace the existing Klustr name with Infrastructure in the application header/sidebar branding,
Add a **Timestamps** option in both locations:

1. **Deployment → Logs**
2. **Pod → Logs**

Requirements:
- Add a toggle/checkbox labeled **Timestamps** in the log viewer toolbar.
- When enabled, display the timestamp for every log entry.
- When disabled, display logs without timestamps (default behavior).
- Ensure timestamps are accurate and formatted consistently.
- Apply the option independently to both Deployment Logs and Pod Logs.
- Preserve all existing log viewer functionality, UI design, filtering, searching, and auto-refresh behavior.

**Important:** Only implement the **Timestamps** feature in these two locations. Do not modify any other functionality, UI components, or existing behavior.


####################################################################################################################
Build a complete **Debian (.deb) package** for the existing application, compatible with my current Linux system.

### 1. Application Build and Packaging
1. Analyze the existing project structure, dependencies, and Linux build requirements.
2. Build the complete application for Linux.
3. Generate a properly configured `.deb` package with all required dependencies, installation paths, permissions, and application metadata.
4. Ensure the application installs and launches correctly.
5. Test the generated package through installation and execution.
6. Preserve all existing application functionality.

### 2. Timestamp UTC/IST Toggle Enhancement

Replace the existing **UTC/IST dropdown** in the Timestamps option with a simple toggle switch.

- Toggle OFF: Display timestamps in UTC.
- Toggle ON: Display timestamps in IST (UTC+05:30).
- Allow users to switch between UTC and IST at any time.
- Apply timezone changes immediately without restarting the application.
- Ensure the toggle works in both:
  - Deployment → Logs
  - Pod → Logs
- Keep UTC as the default timezone unless another default is already configured.
- Display timestamps accurately without modifying the original log data.
- Preserve the existing drag-and-drop UI functionality.
- Remove the old UTC/IST dropdown and use only the simple toggle switch.
- Maintain consistent timestamp formatting in both log viewers.

### 3. Final Package Location

Save the final `.deb` package in this exact directory:

`/home/rvsingh/Claude-ai/klustr-package`

### 4. Final Verification

- Verify that the generated `.deb` includes the latest UTC/IST toggle implementation.
- Confirm that both Deployment Logs and Pod Logs support timezone switching.
- Verify that switching between UTC and IST works immediately.
- Confirm successful package installation and application launch.
- Ensure no existing functionality has been broken.

**Important:** Only make the required timestamp UI enhancement and Linux packaging changes. Do not modify unrelated features, application workflows, existing UI components, or functionality.

**Final Deliverable:** A fully tested, installable `.deb` package containing the complete application and the updated UTC/IST timestamp toggle, saved in the specified output directory.
