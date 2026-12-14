import express from "express";
import path from "path";
import {fileURLToPath} from "url";
import type {Server as HttpServer} from "http";
import {signaling} from "./signaling/index.js"
import {describeIceProvider, getIceServers} from "./signaling/credentials.js";

// Last line of defense: a bug in one handler must not take down every room on the server
process.on("unhandledRejection", (reason) => {
    console.error("Unhandled promise rejection:", reason);
});

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app: express.Express = express();

// Express server the static files of the in-browser client
app.use(express.static(path.join(__dirname, '../../frontend/dist')));

const port = Number(process.env.PORT || 3001);

const server: HttpServer = app.listen(port, () => {
    console.log(`server is running on http://localhost:${port}`)
    console.log(`ICE servers: ${describeIceProvider()}`);
    // warm up the credential cache so the first joiner doesn't wait for the provider
    void getIceServers();
})

// binds all the signaling logic via Socket.IO to the server
signaling(server);
