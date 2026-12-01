import { render } from "preact";
import { App } from "./App.js";
import { browserStream, createApi } from "./api.js";

const root = document.getElementById("root");
if (root) {
  render(
    <App api={createApi({ fetch: window.fetch.bind(window), stream: browserStream })} />,
    root,
  );
}
