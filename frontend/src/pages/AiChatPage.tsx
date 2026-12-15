import { t as tr, useLocale } from "../i18n";
import { useEffect, useRef, useState } from "react";
import { api, type Overview, type Task, type TaskFlow } from "../api";
import { PlusIcon } from "@phosphor-icons/react";
import { Button } from "../components/ui/button";
import { PageHeading } from "../components/shared";
import { AiChatHistory } from "../components/AiChatHistory";
import { AiChatThread } from "../components/AiChatThread";
import { AiChatWorkspace } from "../components/AiChatWorkspace";
import { safeLogError } from "../lib/safe-log";

async function waitForTask(triggerId: string): Promise<Task | null> {
  for (let attempt = 0; attempt < 12; attempt += 1) {
    const { tasks } = await api.tasks();
    const created = tasks.find((task) => task.originTriggerId === triggerId);
    if (created) return created;
    await new Promise((resolve) => setTimeout(resolve, 300));
  }
  return null;
}

export function AiChatPage({
  data,
  refresh,
  notify,
  onTask,
}: {
  data: Overview;
  refresh: () => Promise<void>;
  notify: (text: string, error?: boolean) => void;
  onTask: (id: string) => void;
}) {
  useLocale();
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [newSession, setNewSession] = useState(false);
  const [search, setSearch] = useState("");
  const [flow, setFlow] = useState<TaskFlow | null>(null);
  const [loadedFlowKey, setLoadedFlowKey] = useState("");
  const [draft, setDraft] = useState("");
  const [sending, setSending] = useState(false);
  const flowReq = useRef(0);

  const tasksStamp = data.tasks.map((t) => `${t.id}:${t.updatedAt}`).join("|");
  const latestId =
    [...data.tasks].sort((a, b) =>
      b.updatedAt.localeCompare(a.updatedAt),
    )[0]?.id ?? null;
  const activeId = newSession ? null : (selectedId ?? latestId);
  const selected = data.tasks.find((task) => task.id === activeId) ?? null;
  const visibleFlow = flow?.task.id === activeId ? flow : null;
  const flowKey = `${activeId ?? ""}:${tasksStamp}`;
  const flowLoading = !!activeId && loadedFlowKey !== flowKey;

  useEffect(() => {
    if (!activeId) return;
    const id = ++flowReq.current;
    api
      .flow(activeId)
      .then((result) => {
        if (flowReq.current === id) setFlow(result);
      })
      .catch((error: unknown) => {
        safeLogError(error);
        if (flowReq.current === id) setFlow(null);
      })
      .finally(() => {
        if (flowReq.current === id) setLoadedFlowKey(flowKey);
      });
  }, [activeId, flowKey]);

  const send = () => {
    const text = draft.trim();
    if (!text || sending) return;
    setSending(true);
    const action = activeId
      ? api.message(activeId, text).then(() => notify(tr("aichat.sent")))
      : api.createTask(text).then((result) =>
          waitForTask(result.trigger.id).then((created) => {
            if (created) setSelectedId(created.id);
            notify(tr("aichat.created"));
          }),
        );
    action
      .then(() => {
        setDraft("");
        setNewSession(false);
        void refresh();
      })
      .catch((error: unknown) => {
        safeLogError(error);
        notify(
          error instanceof Error ? error.message : tr("aichat.workspaceError"),
          true,
        );
      })
      .finally(() => setSending(false));
  };

  return (
    <>
      <PageHeading
        eyebrow="AI CHAT"
        title={tr("aichat.title")}
        description={tr("aichat.description")}
        action={
          <Button
            className="primary-action"
            onClick={() => {
              setNewSession(true);
              setSelectedId(null);
              setDraft("");
              setFlow(null);
            }}
          >
            <PlusIcon />
            {tr("aichat.newSession")}
          </Button>
        }
      />
      <section className="aichat-layout">
        <AiChatHistory
          tasks={data.tasks}
          selectedId={activeId}
          search={search}
          onSearch={setSearch}
          onSelect={(id) => {
            setNewSession(false);
            setSelectedId(id);
          }}
        />
        <AiChatThread
          task={selected}
          flow={visibleFlow}
          loading={flowLoading}
          draft={draft}
          sending={sending}
          onDraft={setDraft}
          onSend={send}
          onTask={onTask}
        />
        <AiChatWorkspace
          taskId={activeId}
          tasksStamp={tasksStamp}
          notify={notify}
        />
      </section>
    </>
  );
}
