import { exampleSetup } from "prosemirror-example-setup";
import { Schema } from "prosemirror-model";
import { schema } from "prosemirror-schema-basic";
import { EditorState } from "prosemirror-state";
import { EditorView } from "prosemirror-view";
import "prosemirror-view/style/prosemirror.css";
import { createElement, useState } from "react";
import { createRoot } from "react-dom/client";

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

/** The textarea beside the model shows what React believes the value is. */
function Controlled() {
  const [value, setValue] = useState("");
  return createElement(
    "div",
    null,
    createElement("input", {
      id: "controlled",
      "aria-label": "Controlled",
      value,
      onChange: (e: { target: HTMLInputElement }) => setValue(e.target.value),
    }),
    createElement("output", { id: "model" }, value),
  );
}
createRoot($("react")).render(createElement(Controlled));

const basic = new Schema({ nodes: schema.spec.nodes, marks: schema.spec.marks });
const view = new EditorView($("prosemirror"), {
  state: EditorState.create({
    schema: basic,
    plugins: exampleSetup({ schema: basic, menuBar: false }),
  }),
});

declare global {
  interface Window {
    fixture: { setProse(): void; prose(): string; proseHtml(): string };
  }
}
window.fixture = {
  /** Plain text followed by a bold word and a link, to check formatting survives. */
  setProse() {
    const link = basic.marks.link!.create({ href: "https://example.com/" });
    const paragraph = basic.node("paragraph", null, [
      basic.text("I recieved the "),
      basic.text("important", [basic.marks.strong!.create()]),
      basic.text(" "),
      basic.text("document", [link]),
      basic.text("."),
    ]);
    view.dispatch(view.state.tr.replaceWith(0, view.state.doc.content.size, paragraph));
    view.focus();
  },
  prose: () => view.state.doc.textContent,
  proseHtml: () => view.dom.innerHTML,
};

const host = $("shadow").attachShadow({ mode: "open" });
const shadowed = document.createElement("textarea");
shadowed.id = "shadowed";
shadowed.rows = 2;
shadowed.setAttribute("aria-label", "Shadow");
host.append(shadowed);

let submissions = 0;
$("form").addEventListener("submit", (e) => {
  e.preventDefault();
  $("submits").textContent = String(++submissions);
});

$("add").addEventListener("click", () => {
  const area = document.createElement("textarea");
  area.id = "added";
  area.setAttribute("aria-label", "Added");
  $("dynamic").replaceChildren(area);
});
$("navigate").addEventListener("click", () => {
  history.pushState({}, "", "#/compose");
  const area = document.createElement("textarea");
  area.id = "routed";
  area.setAttribute("aria-label", "Routed");
  $("dynamic").replaceChildren(area);
});
