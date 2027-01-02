/**
 * @file src/services/ai/internal/tool-setup.es.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The Spanish of the AI tool setup table (tool-setup.ts) and of the client question
 *   options (tool-branch.ts, client-families.ts), keyed by the English text each s() call passes.
 *   s() reads it when the reader asks for Spanish; a string missing here is said in English, and
 *   test/unit/ai-tool-setup-es.test.ts fails on it. Strings built from values (templates) carry their
 *   Spanish in the call itself.
 * @structure TOOL_SETUP_ES: Record<English, Spanish>
 * @usage import { TOOL_SETUP_ES } from './tool-setup.es.js';
 * @version-history
 *   v1.0.2 — 2027-01-02 — The sentences changed in tool-setup.ts v1.14.0.
 *   v1.0.1 — 2026-12-23 — The approved wording, and the keys of four English texts that changed.
 *   v1.0.0 — 2026-12-13 — Initial: 128 strings, es-419.
 */
export const TOOL_SETUP_ES: Readonly<Record<string, string>> = {
    "Free text. It is only the label you will see in the connector list.":
        "Texto libre. Es solo el nombre que verás en la lista de conectores.",
    "Windows: download the install script":
        "Windows: descargar el script de instalación",
    "Mac: download the install script":
        "Mac: descargar el script de instalación",
    "Double-click the file: it runs the one command and waits for a key so you can read the result.":
        "Haz doble clic en el archivo: ejecuta el comando y espera a que presiones una tecla, para que alcances a leer el resultado.",
    "Double-click the file. If the Mac refuses a downloaded script, right-click it and choose Open, once.":
        "Haz doble clic en el archivo. Si la Mac no deja abrir un script descargado, haz clic derecho en él y elige Open, una sola vez.",
    "The client asks you to confirm, then the sign-in opens in your browser.":
        "La aplicación te pide que confirmes, y luego el inicio de sesión se abre en tu navegador.",
    "You do not need these. This server registers the client automatically (RFC 7591), so there is nothing to paste. If the window asks which OAuth client to use, keep the one Claude has chosen: Claude’s own client and automatic registration both work here.":
        "No los necesitas. Este servidor registra el cliente automáticamente (RFC 7591), así que no hay nada que pegar. Si la ventana te pregunta qué cliente OAuth usar, deja el que eligió Claude: el cliente propio de Claude y el registro automático funcionan aquí.",
    "Open claude.ai and go to Customize, then Connectors.":
        "Abre claude.ai y ve a Customize y luego a Connectors.",
    "Click Add, then Add custom connector.":
        "Haz clic en Add y elige Add custom connector.",
    "Give the server URL below, and the name if the window asks for one. Click Continue if you see it, keep the sign-in method Claude has chosen, and click Add.":
        "Escribe la URL del servidor de abajo, y el nombre si la ventana lo pide. Haz clic en Continue si aparece, deja el método de inicio de sesión que eligió Claude y haz clic en Add.",
    "Sign in to this server in the tab that opens, with your own account.":
        "En la pestaña que se abre, inicia sesión en este servidor con tu propia cuenta.",
    "Start a NEW conversation.":
        "Empieza una conversación NUEVA.",
    "Pro, Max, Ultra, Team and Enterprise. A free account can hold one custom connector, but its limits run out in real work, so use Pro or a higher plan. On Team and Enterprise an owner adds it under Organization settings > Connectors > Add > Custom > Web, and until they do, you cannot. This server must be reachable from the public internet.":
        "Pro, Max, Ultra, Team y Enterprise. Una cuenta gratuita admite un conector personalizado, pero sus límites de uso se agotan en el trabajo real, así que usa Pro o un plan superior. En Team y Enterprise, un propietario lo agrega en Organization settings > Connectors > Add > Custom > Web, y mientras no lo haga, tú no puedes agregarlo. Este servidor tiene que ser accesible desde internet.",
    "Settings > Your Claude > Instructions (Account > Instructions for Claude in the older settings). Applies to every new conversation on the account.":
        "Settings > Your Claude > Instructions (en la configuración anterior, Account > Instructions for Claude). Se aplica a cada conversación nueva de la cuenta.",
    "Open Claude Desktop and go to Customize, then Connectors.":
        "Abre Claude Desktop y ve a Customize y luego a Connectors.",
    "A browser tab opens for sign-in. Sign in to this server with your own account and approve the access it asks for.":
        "Se abre una pestaña del navegador para iniciar sesión. Inicia sesión en este servidor con tu propia cuenta y aprueba el acceso que te pide.",
    "Start a NEW conversation. A chat that was already open does not get the tools.":
        "Empieza una conversación NUEVA. Un chat que ya estaba abierto no recibe las herramientas.",
    "Pro, Max, Ultra, Team and Enterprise. A free account can hold exactly one custom connector, but its limits run out in real work, so use Pro or a higher plan.":
        "Pro, Max, Ultra, Team y Enterprise. Una cuenta gratuita admite exactamente un conector personalizado, pero sus límites de uso se agotan en el trabajo real, así que usa Pro o un plan superior.",
    "Run the command below in a terminal. Add -s user to make it available in all your projects; without it the server is added for the current project only.":
        "Ejecuta el comando de abajo en una terminal. Agrega -s user para tenerlo en todos tus proyectos; sin eso, el servidor se agrega solo al proyecto actual.",
    "Run claude mcp list. The server should show as Connected. Needs authentication means the sign-in has not been completed yet.":
        "Ejecuta claude mcp list. El servidor debería aparecer como Connected. Needs authentication significa que todavía no terminaste de iniciar sesión.",
    "Inside Claude Code, type /mcp to see the server and its tool count.":
        "Dentro de Claude Code, escribe /mcp para ver el servidor y cuántas herramientas tiene.",
    "Save it as .mcp.json at the root of a project. Claude Code offers the server to whoever opens that project, and it can be committed: there is nothing private in it.":
        "Guárdalo como .mcp.json en la raíz de un proyecto. Claude Code le ofrece el servidor a quien abra ese proyecto, y puedes hacer commit del archivo: no tiene nada privado.",
    "Streamable HTTP. In JSON config the same transport is also spelled streamable-http.":
        "Streamable HTTP. En la configuración JSON, el mismo transporte también se escribe streamable-http.",
    "Server name":
        "Nombre del servidor",
    "Your own choice. It is the name you will see in /mcp.":
        "Lo eliges tú. Es el nombre que verás en /mcp.",
    "local is the default (this project, only you). user makes it available in all your projects. project writes it into .mcp.json and shares it with the team.":
        "local es el valor predeterminado (este proyecto, solo tú). user lo deja disponible en todos tus proyectos. project lo escribe en .mcp.json y lo comparte con el equipo.",
    "CLAUDE.md at the root of the project. Claude Code reads it at the start of every session. For all your projects at once, ~/.claude/CLAUDE.md.":
        "CLAUDE.md en la raíz del proyecto. Claude Code lo lee al comienzo de cada sesión. Para todos tus proyectos a la vez: ~/.claude/CLAUDE.md.",
    "Open ChatGPT in a browser. The desktop and mobile apps cannot do this.":
        "Abre ChatGPT en un navegador. Las aplicaciones de escritorio y de celular no permiten hacerlo.",
    "Go to chatgpt.com/plugins, click + and choose Add custom MCP server. You do not need to turn Developer mode on.":
        "Ve a chatgpt.com/plugins, haz clic en + y elige Add custom MCP server. No hace falta activar Developer mode.",
    "Fill the fields with the values below and choose OAuth as the authentication. The URL must end in /v1/mcp; without the path it will not connect.":
        "Completa los campos con los valores de abajo y elige OAuth como autenticación. La URL tiene que terminar en /v1/mcp; sin esa ruta, no se conecta.",
    "Confirm with I understand and want to continue, choose Create as a plugin, and then install the plugin. Sign in when ChatGPT asks: during the installation, or the first time it uses a tool.":
        "Confirma con I understand and want to continue, elige Create as a plugin y luego instala el plugin. Inicia sesión cuando ChatGPT lo pida: durante la instalación o la primera vez que use una herramienta.",
    "Start a new conversation and call it with @AIMEAT.":
        "Empieza una conversación nueva y llámalo escribiendo @AIMEAT.",
    "This server registers the client itself (RFC 7591), so there is no client ID or secret to paste.":
        "Este servidor registra el cliente por su cuenta (RFC 7591), así que no hay que pegar ningún ID de cliente ni secreto.",
    "Business, Enterprise and Edu, with read and write tools. On Business an admin or owner adds it; on Enterprise and Edu also a member who has been given the permission. OpenAI’s pages do not say whether Pro, Plus or Free can add one: you can if + shows Add custom MCP server. Browser only, not in the apps.":
        "Business, Enterprise y Edu, con herramientas de lectura y escritura. En Business lo agrega un administrador o propietario; en Enterprise y Edu, también un miembro que tenga el permiso. Las páginas de OpenAI no dicen si Pro, Plus o Free pueden agregar uno: puedes si + muestra Add custom MCP server. Solo en el navegador, no en las aplicaciones.",
    "OpenAI marks a custom MCP server as being for people who understand the risk: a server can carry tools that write as well as read. Their own warning is worth reading before you confirm it.":
        "OpenAI indica que un servidor MCP personalizado es para quienes entienden el riesgo: un servidor puede tener herramientas que escriben, además de las que leen. Vale la pena leer su propia advertencia antes de confirmar.",
    "Settings > Personalization > Custom instructions, in the field for what ChatGPT should know about you.":
        "Settings > Personalization > Custom instructions, en el campo que pregunta qué debe saber ChatGPT de ti.",
    "Run the command below in a terminal of your own. It writes the server into ~/.codex/config.toml and opens the approval in your browser.":
        "Ejecuta el comando de abajo en tu propia terminal. Escribe el servidor en ~/.codex/config.toml y abre la aprobación en tu navegador.",
    "Sign in if the browser asks, approve, and leave the terminal running until it reports the login. If the browser opens nothing, run codex mcp login aimeat.":
        "Inicia sesión si el navegador te lo pide, aprueba y deja el comando en ejecución hasta que la terminal confirme el inicio de sesión. Si el navegador no abre nada, ejecuta codex mcp login aimeat.",
    "Run codex mcp list and check that the server is listed.":
        "Ejecuta codex mcp list y comprueba que el servidor aparezca en la lista.",
    "The browser says it cannot reach 127.0.0.1: the command stopped before you approved. Nothing is lost. Run codex mcp login aimeat again and leave it running.":
        "El navegador dice que no puede conectarse a 127.0.0.1: el comando se detuvo antes de que aprobaras. No se perdió nada. Ejecuta codex mcp login aimeat otra vez y déjalo en ejecución.",
    "Codex runs on another machine than your browser: run codex mcp login aimeat --no-browser, open the address it prints, approve, and paste the address your browser ends on back into the terminal.":
        "Codex se ejecuta en una computadora distinta de la de tu navegador: ejecuta codex mcp login aimeat --no-browser, abre la dirección que muestra, aprueba y pega en la terminal la dirección que queda al final en la barra de tu navegador.",
    "Config file":
        "Archivo de configuración",
    "For one project only, .codex/config.toml in the project (trusted projects only).":
        "Para un solo proyecto: .codex/config.toml dentro del proyecto (solo en proyectos de confianza).",
    "Codex CLI, the Codex extension in your editor and the ChatGPT desktop app share this configuration, so the server is added once for all three.":
        "Codex CLI, la extensión de Codex en tu editor y la aplicación de escritorio de ChatGPT comparten esta configuración, así que el servidor se agrega una sola vez para las tres.",
    "AGENTS.md at the root of the project. Codex reads it before it starts working, and it is part of the repository.":
        "AGENTS.md en la raíz del proyecto. Codex lo lee antes de empezar a trabajar, y el archivo forma parte del repositorio.",
    "Cursor is now called Grok Build. Use the one-click install button on this server’s connect page: it opens the app and pre-fills everything.":
        "Cursor ahora se llama Grok Build. Usa el botón de instalación con un clic en la página de conexión de este servidor: abre la aplicación y deja todo completado.",
    "The app asks for confirmation. Accept it, and complete the sign-in in the browser.":
        "La aplicación te pide una confirmación. Acéptala y termina de iniciar sesión en el navegador.",
    "By hand instead: save the file below as mcp.json and restart the app. The server is then listed under Customize > MCPs.":
        "Si prefieres hacerlo a mano: guarda el archivo de abajo como mcp.json y reinicia la aplicación. Después, el servidor aparece en Customize > MCPs.",
    "Save it as mcp.json in the .cursor folder of your home directory, or in .cursor inside a project to keep it to that project.":
        "Guárdalo como mcp.json en la carpeta .cursor de tu directorio personal, o en .cursor dentro de un proyecto si lo quieres solo para ese proyecto.",
    "Add to Grok Build (Cursor)":
        "Agregar a Grok Build (Cursor)",
    "Transport":
        "Transporte",
    "Streamable HTTP. The app also takes SSE and stdio; this server speaks HTTP.":
        "Streamable HTTP. La aplicación también admite SSE y stdio; este servidor usa HTTP.",
    "A paid plan. Grok Build’s pages do not say whether the free plan includes MCP. Older Cursor plans continue.":
        "Un plan de pago. Las páginas de Grok Build no dicen si el plan gratuito incluye MCP. Los planes anteriores de Cursor siguen vigentes.",
    "AGENTS.md at the root of the project, or Customize > Rules for a rule that applies to every project.":
        "AGENTS.md en la raíz del proyecto, o Customize > Rules para una regla que se aplique a todos los proyectos.",
    "Open the Command Palette (Ctrl+Shift+P, on a Mac Cmd+Shift+P) and run MCP: Add Server.":
        "Abre la paleta de comandos (Ctrl+Shift+P; en Mac, Cmd+Shift+P) y ejecuta MCP: Add Server.",
    "Choose HTTP as the type, then give the values below.":
        "Elige HTTP como tipo y luego ingresa los valores de abajo.",
    "Choose Global, then Copilot Global, to make it available everywhere.":
        "Elige Global y luego Copilot Global para tenerlo disponible en todas partes.",
    "Complete the sign-in in the browser, then run Chat: Open Customizations and check the server is listed under MCP Servers.":
        "Termina de iniciar sesión en el navegador, luego ejecuta Chat: Open Customizations y comprueba que el servidor aparezca en MCP Servers.",
    "Save it as .vscode/mcp.json in a project. For every project at once, run MCP: Open User Configuration and put the same servers block in the file it opens.":
        "Guárdalo como .vscode/mcp.json en un proyecto. Para todos los proyectos a la vez, ejecuta MCP: Open User Configuration y pon el mismo bloque servers en el archivo que se abre.",
    "Add to VS Code":
        "Agregar a VS Code",
    "Workspace scope. For your user profile, run MCP: Open User Configuration.":
        "Alcance del espacio de trabajo. Para tu perfil de usuario, ejecuta MCP: Open User Configuration.",
    "AGENTS.md at the root of the project, or .github/copilot-instructions.md, which Copilot reads in every chat in that repository.":
        "AGENTS.md en la raíz del proyecto, o .github/copilot-instructions.md, que Copilot lee en cada chat de ese repositorio.",
    "Let this server write the configuration for you: run `aimeat connect client goose --url <server URL> --owner <your handle>`. It adds the extension and keeps your token out of the file.":
        "Deja que este servidor escriba la configuración por ti: ejecuta `aimeat connect client goose --url <dirección del servidor> --owner <tu nombre de usuario>`. Agrega la extensión y mantiene tu token fuera del archivo.",
    "By hand instead: open the goose config file below and add an extension of type streamable_http with the values here.":
        "Si prefieres hacerlo a mano: abre el archivo de configuración de goose que aparece abajo y agrega una extensión de tipo streamable_http con estos valores.",
    "Start a session with `goose session` and ask it what AIMEAT tools it can see.":
        "Inicia una sesión con `goose session` y pregúntale qué herramientas de AIMEAT ve.",
    "Extension name":
        "Nombre de la extensión",
    "Type":
        "Tipo",
    "goose calls HTTP transport streamable_http. SSE is a different, older setting and does not work here.":
        "goose llama streamable_http al transporte HTTP. SSE es otro ajuste, más antiguo, y no funciona aquí.",
    "On Windows the same file is under the Block/goose folder in %APPDATA%.":
        "En Windows, el mismo archivo está en la carpeta Block/goose dentro de %APPDATA%.",
    "Point goose at a strong reasoning model. DeepSeek V4 Pro 0813 via OpenRouter is a good pick, with reasoning enabled.":
        "Configura goose con un modelo de razonamiento potente. DeepSeek V4 Pro 0813 a través de OpenRouter es una buena opción, con el razonamiento activado.",
    ".goosehints at the root of the project, which goose reads at the start of every session there. For something that should apply everywhere, use a recipe instead.":
        ".goosehints en la raíz del proyecto, que goose lee al comienzo de cada sesión en ese proyecto. Para algo que deba aplicarse en todas partes, usa mejor una recipe.",
    "Open grok.com/connectors.":
        "Abre grok.com/connectors.",
    "Click New Connector and choose Custom.":
        "Haz clic en New Connector y elige Custom.",
    "Give the MCP server URL below and complete the sign-in it asks for.":
        "Ingresa la URL del servidor MCP que aparece abajo y termina de iniciar sesión cuando te lo pida.",
    "Every Grok user. On Business and Enterprise, an admin adds the connector first. The server also has to be reachable from the public internet, so a server on localhost will not work here.":
        "Todos los usuarios de Grok. En Business y Enterprise, primero un administrador agrega el conector. Además, el servidor tiene que ser accesible desde internet, así que un servidor en localhost no funciona aquí.",
    "Pick Grok’s strongest model, with reasoning on. The setup fails on the cheap default model.":
        "Elige el modelo más potente de Grok, con el razonamiento activado. Con el modelo predeterminado, que es el económico, la configuración falla.",
    "Open the mode menu next to the chat box, find Custom Instructions and click Customize. Applies to all your conversations.":
        "Abre el menú de modos junto al cuadro del chat, busca Custom Instructions y haz clic en Customize. Se aplica a todas tus conversaciones.",
    "Open Le Chat, now called Vibe, in a browser and open Connectors in the sidebar.":
        "Abre Le Chat, que ahora se llama Vibe, en un navegador y abre Connectors en la barra lateral.",
    "Click + Add Connector and open the Custom MCP Connector tab.":
        "Haz clic en + Add Connector y abre la pestaña Custom MCP Connector.",
    "Fill the fields with the values below and click Connect. Le Chat finds the sign-in by itself: complete it in the window that opens.":
        "Completa los campos con los valores de abajo y haz clic en Connect. Le Chat encuentra por su cuenta cómo iniciar sesión: termina el inicio de sesión en la ventana que se abre.",
    "In a conversation, open Tools (+ or /) and turn the connector on.":
        "En una conversación, abre Tools (+ o /) y activa el conector.",
    "No spaces or special characters.":
        "Sin espacios ni caracteres especiales.",
    "Optional.":
        "Opcional.",
    "Free, Pro and Max: the account owner adds it. On a team plan an administrator adds it. This server must answer over HTTPS with a valid certificate.":
        "Free, Pro y Max: lo agrega el titular de la cuenta. En un plan de equipo, lo agrega un administrador. Este servidor tiene que responder por HTTPS con un certificado válido.",
    "Context > Instructions in the sidebar. Applies to every new conversation; a Project has instructions of its own under Instructions > Customize.":
        "Context > Instructions en la barra lateral. Se aplica a cada conversación nueva; un Project tiene sus propias instrucciones en Instructions > Customize.",
    "Open LM Studio 0.4.10 or later (earlier versions connect but cannot sign in).":
        "Abre LM Studio 0.4.10 o una versión posterior (las anteriores se conectan, pero no pueden iniciar sesión).",
    "In the Program tab of the right-hand sidebar, click Install, then Edit mcp.json.":
        "En la pestaña Program de la barra lateral derecha, haz clic en Install y luego en Edit mcp.json.",
    "Add the server below under mcpServers and save. LM Studio loads it when the file is saved.":
        "Agrega el servidor de abajo dentro de mcpServers y guarda. LM Studio lo carga al guardar el archivo.",
    "Complete the sign-in in the browser that opens, then chat with a model that can call tools.":
        "Termina de iniciar sesión en el navegador que se abre y luego chatea con un modelo que pueda llamar herramientas.",
    "The entry in mcp.json":
        "Entrada en mcp.json",
    "On Windows, %USERPROFILE%\\.lmstudio\\mcp.json.":
        "En Windows, %USERPROFILE%\\.lmstudio\\mcp.json.",
    "LM Studio runs the model on your own computer, so the answers are only as good as that model. Pick the largest model that runs well and calls tools.":
        "LM Studio ejecuta el modelo en tu propia computadora, así que las respuestas son tan buenas como ese modelo. Elige el modelo más grande que funcione bien y sepa llamar herramientas.",
    "The System Prompt of a chat (Ctrl+E, on a Mac Cmd+E). Save it as a preset to use it again in other chats.":
        "El System Prompt de un chat (Ctrl+E; en Mac, Cmd+E). Guárdalo como preset para usarlo de nuevo en otros chats.",
    "Run the command below in a terminal. -s user makes it available in all your projects; without it the server is added to the current project only.":
        "Ejecuta el comando de abajo en una terminal. -s user lo deja disponible en todos tus proyectos; sin eso, el servidor se agrega solo al proyecto actual.",
    "Start gemini and type /mcp auth aimeat, then complete the sign-in in the browser.":
        "Inicia gemini y escribe /mcp auth aimeat; luego termina de iniciar sesión en el navegador.",
    "Run gemini mcp list and check that the server is listed.":
        "Ejecuta gemini mcp list y comprueba que el servidor aparezca en la lista.",
    "In ~/.gemini/settings.json the field is httpUrl. The field url means SSE, which this server does not speak.":
        "En ~/.gemini/settings.json, el campo se llama httpUrl. El campo url corresponde a SSE, que este servidor no admite.",
    "GEMINI.md at the root of the project, which Gemini CLI reads with every prompt. For all your projects at once, ~/.gemini/GEMINI.md.":
        "GEMINI.md en la raíz del proyecto, que Gemini CLI lee con cada prompt. Para todos tus proyectos a la vez: ~/.gemini/GEMINI.md.",
    "Open gemini.google.com on a computer. Custom apps are added in the web app only; once added, they also work in the Gemini mobile app.":
        "Abre gemini.google.com en una computadora. Las aplicaciones personalizadas solo se agregan desde la versión web; una vez agregadas, también funcionan en la aplicación de Gemini para celular.",
    "Open Settings at the bottom and choose Connected Apps.":
        "Abre Settings en la parte de abajo y elige Connected Apps.",
    "Gemini CLI works with Gemini Code Assist Standard or Enterprise, or with a paid API key. Google moved free accounts and Google AI Pro and Ultra to Antigravity CLI on 18 June 2026. There, run agy mcp add --type http aimeat and this server’s URL, then type /mcp, choose aimeat and then Authenticate.":
        "Gemini CLI funciona con Gemini Code Assist Standard o Enterprise, o con una clave de API de pago. Google pasó las cuentas gratuitas y Google AI Pro y Ultra a Antigravity CLI el 18 de junio de 2026. Ahí, ejecuta agy mcp add --type http aimeat y la URL de este servidor, luego escribe /mcp, elige aimeat y después Authenticate.",
    "Under Custom apps, enter the address below as the MCP server URL and click Next. If you have added an app before, click Add a custom app first.":
        "En Custom apps, ingresa la dirección de abajo como MCP server URL y haz clic en Next. Si ya agregaste una aplicación antes, haz clic primero en Add a custom app.",
    "Complete the sign-in as the screen asks.":
        "Termina de iniciar sesión como te indica la pantalla.",
    "To make Gemini use this server in a prompt, type @ and choose the app.":
        "Para que Gemini use este servidor en un prompt, escribe @ y elige la aplicación.",
    "Leave the credentials empty. This server registers the client itself (Dynamic Client Registration, RFC 7591).":
        "Deja vacías las credenciales. Este servidor registra el cliente por su cuenta (Dynamic Client Registration, RFC 7591).",
    "Google offers custom apps only when you are in the United States, 18 or over, signed in with a personal Google Account (not a work or school account), using Gemini in English, with History on (the setting was called Keep Activity). Google names no paid plan for it. Anywhere else, AIMEAT gives you a ready prompt: you paste it into Gemini and bring the answer back here.":
        "Google ofrece las aplicaciones personalizadas solo si estás en Estados Unidos, tienes 18 años o más, iniciaste sesión con una cuenta personal de Google (no de trabajo ni de estudios), usas Gemini en inglés y tienes History activado (antes ese ajuste se llamaba Keep Activity). Google no indica ningún plan de pago para esto. En los demás casos, AIMEAT te da un prompt listo: lo pegas en Gemini y traes la respuesta de vuelta aquí.",
    "A Gem: click Settings at the bottom, then Gems and New Gem, and write the instructions in its instructions box. Click Save.":
        "Un Gem: haz clic en Settings en la parte inferior, luego en Gems y New Gem, y escribe las instrucciones en su cuadro de instrucciones. Haz clic en Save.",
    "Open Plugins in the sidebar.":
        "Abre Plugins en la barra lateral.",
    "Click Add custom, choose Add MCP connector, and then Remote.":
        "Haz clic en Add custom, elige Add MCP connector y luego Remote.",
    "Fill the fields with the values below, tick the box about the risk and click Add as plugin. Then click Connect and complete the sign-in.":
        "Completa los campos con los valores de abajo, marca la casilla sobre el riesgo y haz clic en Add as plugin. Luego haz clic en Connect y termina de iniciar sesión.",
    "Leave both empty. This server registers the client itself (RFC 7591).":
        "Deja ambos vacíos. Este servidor registra el cliente por su cuenta (RFC 7591).",
    "You add it for your own account or for an Enterprise organization, where an admin first turns on Allow members to add custom connectors. Perplexity’s page does not say whether Pro or Free can add one. This server must be reachable from the public internet.":
        "Lo agregas para tu propia cuenta o para una organización Enterprise, donde un administrador activa primero Allow members to add custom connectors. La página de Perplexity no dice si Pro o Free pueden agregar uno. Este servidor tiene que ser accesible desde internet.",
    "Settings > Personalization > Custom instructions for your account; a Project has its own instructions in its settings (the gear beside its title).":
        "Settings > Personalization > Custom instructions para toda tu cuenta; un Project tiene sus propias instrucciones en su configuración (el engranaje junto a su título).",
    "Run the command below where OpenClaw runs.":
        "Ejecuta el comando de abajo en la computadora o el servidor donde se ejecuta OpenClaw.",
    "Run openclaw mcp login aimeat and complete the sign-in in the browser.":
        "Ejecuta openclaw mcp login aimeat y termina de iniciar sesión en el navegador.",
    "OpenClaw runs on your own computer or server and uses its own model; use a strong one that calls tools well.":
        "OpenClaw se ejecuta en tu propia computadora o servidor y usa su propio modelo; elige uno potente que llame bien a las herramientas.",
    "AGENTS.md in the agent’s workspace (by default ~/.openclaw/workspace), which OpenClaw loads at the start of every session.":
        "AGENTS.md en el espacio de trabajo del agente (de forma predeterminada, ~/.openclaw/workspace), que OpenClaw carga al comienzo de cada sesión.",
    "Open the agent in Copilot Studio and go to Tools > Add a tool > New tool > Model Context Protocol. If the page looks different, choose Open classic experience from the … menu first.":
        "Abre el agente en Copilot Studio y ve a Tools > Add a tool > New tool > Model Context Protocol. Si la página se ve distinta, elige primero Open classic experience en el menú ….",
    "Give the server URL below, choose OAuth 2.0 and Dynamic discovery, and create the tool.":
        "Ingresa la URL del servidor de abajo, elige OAuth 2.0 y Dynamic discovery, y crea la herramienta.",
    "Sign in to this server when the connection asks, then publish the agent again.":
        "Inicia sesión en este servidor cuando la conexión te lo pida y luego vuelve a publicar el agente.",
    "This server registers the client itself (RFC 7591).":
        "Este servidor registra el cliente por su cuenta (RFC 7591).",
    "Access to Copilot Studio through your organization. This connects an agent you build there, not the Copilot app itself. This server must be reachable from the public internet.":
        "Acceso a Copilot Studio a través de tu organización. Así se conecta un agente que creas allí, no la aplicación Copilot en sí. Este servidor tiene que ser accesible desde internet.",
    "The agent’s Overview page > Instructions > Edit. Publish the agent again for the change to apply.":
        "Página Overview del agente > Instructions > Edit. Vuelve a publicar el agente para que el cambio se aplique.",
    "Something else":
        "Otra cosa",
    "I am not sure":
        "No lo sé",
    "The Gemini app or gemini.google.com":
        "La aplicación de Gemini o gemini.google.com",
    "Gemini CLI, in a terminal":
        "Gemini CLI, en una terminal",
    "The Copilot app, copilot.microsoft.com, or Copilot in Windows or Office":
        "La aplicación de Copilot, copilot.microsoft.com o Copilot en Windows u Office",
    "Copilot Studio, where an agent is built":
        "Copilot Studio, donde se crea un agente",
};
