# Third-party software

The npm package distributes the kit source, templates and documentation. Installation retrieves other projects with their own licensing terms. See the dependency metadata and license files in the installed packages for the exact versions.

| Component | Use | License declared by dependency |
| --- | --- | --- |
| playwright-core | Browser control | Apache-2.0 |
| ffmpeg-static | Locates and downloads an FFmpeg executable | GPL-3.0-or-later |
| @fontsource/inter-tight, @fontsource/jetbrains-mono | Review interface fonts | OFL-1.1 |
| React, React DOM, Vite, @vitejs/plugin-react | Example and development server | MIT |

`vk setup` downloads Chromium through Playwright. The browser and FFmpeg binaries are not in the kit tarball. FFmpeg build options vary by platform. Check the specific binary's license, source and notices before redistributing it. Keep font and dependency notices with any copies you distribute.
