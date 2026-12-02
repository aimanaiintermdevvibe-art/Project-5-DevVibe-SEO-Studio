"use client";

import { useState } from "react";
import { ActionForm, type ActionState } from "./ActionForm";
import { SubmitButton } from "./SubmitButton";

/** Markdown editor with a preview of the last saved version (rendered safely on the server). */
export function DraftEditor({
  postId,
  markdown,
  previewHtml,
  editable,
  action,
}: {
  postId: string;
  markdown: string;
  previewHtml: string;
  editable: boolean;
  action: (s: ActionState, f: FormData) => Promise<ActionState>;
}) {
  const [tab, setTab] = useState<"preview" | "edit">(editable ? "edit" : "preview");
  const [text, setText] = useState(markdown);
  const [base, setBase] = useState(markdown);
  // When the saved draft changes from outside (AI revision, rewrite), load it into the editor.
  if (markdown !== base) {
    setBase(markdown);
    setText(markdown);
  }
  const dirty = text !== markdown;
  return (
    <div className="stack">
      <div className="tabs" role="tablist">
        <button type="button" role="tab" aria-selected={tab === "preview"} className={tab === "preview" ? "on" : ""} onClick={() => setTab("preview")}>
          Preview{dirty ? " (last saved)" : ""}
        </button>
        {editable ? (
          <button type="button" role="tab" aria-selected={tab === "edit"} className={tab === "edit" ? "on" : ""} onClick={() => setTab("edit")}>
            Edit markdown
          </button>
        ) : null}
      </div>
      {tab === "preview" ? (
        <div className="md" dangerouslySetInnerHTML={{ __html: previewHtml }} />
      ) : (
        <ActionForm action={action} className="stack">
          <input type="hidden" name="postId" value={postId} />
          <p className="small muted">
            Replace every <mark className="small">[[PROOF: …]]</mark> with a real DevVibe result or project link, and check every{" "}
            <mark className="small">[[VERIFY: …]]</mark> claim against a source, then delete the marker.
          </p>
          <textarea className="editor" name="draft_md" value={text} onChange={(e) => setText(e.target.value)} spellCheck />
          <div className="row">
            <SubmitButton pending="Saving and checking…" disabled={!dirty}>
              Save and re-check quality
            </SubmitButton>
            {dirty ? <span className="small muted">Unsaved changes</span> : <span className="small faint">Saved</span>}
          </div>
        </ActionForm>
      )}
    </div>
  );
}
