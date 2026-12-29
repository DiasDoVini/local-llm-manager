const { start } = require('./index');
const port = Number(process.env.PORT) || 4317;
start(port).then(({ port }) => console.log(`Local LLM Manager running at http://127.0.0.1:${port}`));
