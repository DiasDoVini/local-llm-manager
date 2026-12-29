[English](README.md) | **Português (Brasil)**

# Local LLM Manager

> **Beta.** Este projeto está em beta: esperem arestas e mudanças. Ele move e cria links de arquivos grandes de modelos, então teste primeiro com dados não críticos e mantenha backups.

Cataloga modelos de IA locais (.gguf, .safetensors…) de várias fontes e cria links (symlink/hardlink) entre pastas, sem duplicar arquivos.

- Web: `node server/cli.js` (ou `iniciar.bat` no Windows) → http://127.0.0.1:4317
- Desktop: `npm install && npm run desktop`

## Idioma

A interface vem em inglês por padrão. Use o seletor de idioma na barra superior para trocar para Português (Brasil); a escolha fica salva no navegador/app. As mensagens de erro seguem o idioma escolhido.
