**English** | [Português (Brasil)](README.pt-BR.md)

# Local LLM Manager

> **Beta.** This project is in beta: expect rough edges and changes. It moves and links large model files, so try it on non-critical data first and keep backups.

Catalogs local AI models (.gguf, .safetensors…) from multiple sources and creates links (symlink/hardlink) between folders, without duplicating files.

- Web: `node server/cli.js` (or `iniciar.bat` on Windows) → http://127.0.0.1:4317
- Desktop: `npm install && npm run desktop`

## Language

The interface is in English by default. Use the language selector in the top bar to switch to Português (Brasil); the choice is remembered in the browser/app. Error messages follow the selected language.
