"use client";

import { CheckCircle2, User, Users, X } from "lucide-react";
import { useEffect, useState } from "react";
import { ChunkEditorModal } from "@/components/history/ChunkEditorModal";
import { StudioPageShell } from "@/components/layout/StudioPageShell";
import { useVoiceWorkspace } from "@/contexts/VoiceWorkspaceProvider";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { AudioPreview } from "@/components/voiceover/AudioPreview";
import { BurmeseLexiconModal } from "@/components/voiceover/BurmeseLexiconModal";
import { GenerateButton } from "@/components/voiceover/GenerateButton";
import { NormalizationApprovalPanel } from "@/components/voiceover/NormalizationApprovalPanel";
import { ScriptInput } from "@/components/voiceover/ScriptInput";
import { StatusPanel } from "@/components/voiceover/StatusPanel";
import { CastPanel } from "@/components/voiceover/CastPanel";
import { VoiceSettings } from "@/components/voiceover/VoiceSettings";

export default function Home() {
  const ws = useVoiceWorkspace();
  const [confirmDeleteProfile, setConfirmDeleteProfile] = useState(false);
  const [deletingProfile, setDeletingProfile] = useState(false);
  const [confirmNewProject, setConfirmNewProject] = useState(false);
  const [chunkModalOpen, setChunkModalOpen] = useState(false);
  const [lexiconOpen, setLexiconOpen] = useState(false);

  // Consume one-shot draft sent from Script tab during this session (never restores old sessions)
  useEffect(() => {
    void ws.consumePendingScriptDraft();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Keyboard shortcut: Ctrl+Enter starts generation when ready
  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (!(event.ctrlKey || event.metaKey) || event.altKey || event.shiftKey || event.key !== "Enter") return;
      if (ws.generateDisabled || ws.capabilityDisabled) return;
      event.preventDefault();
      void ws.generateAudio();
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [ws.generateDisabled, ws.capabilityDisabled, ws.generateAudio]);

  const selectedProfile = ws.profiles.find((item) => item.id === ws.selectedProfileId);
  const hasWorkspaceContent = Boolean(ws.title.trim() || ws.script.trim() || ws.audioResult);

  function handleNewProjectClick() {
    if (ws.isGenerating || !hasWorkspaceContent) return;
    // Ask confirmation only if user has an ungenerated script draft
    if (ws.script.trim() && !ws.audioResult) {
      setConfirmNewProject(true);
      return;
    }
    ws.resetWorkspace();
  }

  async function handleConfirmDeleteProfile() {
    setDeletingProfile(true);
    try {
      await ws.deleteSelectedProfile();
      setConfirmDeleteProfile(false);
    } finally {
      setDeletingProfile(false);
    }
  }

  return (
    <StudioPageShell
      activeTab="voiceover"
      badge="Delights Vox"
      title="Voice Over"
      description="Paste your Burmese script, select a voice, generate audio, and refine individual chunks right from Audio Preview."
>
      <div className="grid gap-5 lg:grid-cols-[minmax(0,1.35fr)_minmax(320px,0.65fr)]">
        <div className="grid min-w-0 gap-5">
          <ScriptInput
            title={ws.title}
            script={ws.script}
            error={ws.scriptError}
            onTitleChange={ws.setTitle}
            onScriptChange={ws.setScript}
            onNewProject={handleNewProjectClick}
            newProjectDisabled={ws.isGenerating || !hasWorkspaceContent}
            speakerMode={ws.speakerMode}
            speakers={ws.speakers}
            onSwitchToMultiSpeaker={ws.switchToMultiSpeakerWithDetected}
          />
          <NormalizationApprovalPanel
            result={ws.normalization}
            loading={ws.normalizationLoading}
            approved={ws.normalizationApproved}
            onRefresh={() => void ws.refreshNormalization()}
            onApprove={() => ws.setNormalizationApproved(true)}
            onOpenLexicon={() => setLexiconOpen(true)}
          />
        </div>

        <aside className="grid min-w-0 content-start gap-5">
          {/* Studio Speaker Mode Toggle: Single vs Multi-Speaker Podcast */}
          <div className="studio-card-bg flex items-center justify-between gap-2 rounded-2xl border p-2">
            <div className="grid w-full grid-cols-2 gap-1.5">
              <button
                type="button"
                disabled={ws.isGenerating}
                onClick={() => ws.setSpeakerMode("single")}
                className={`inline-flex items-center justify-center gap-1.5 rounded-xl px-3 py-2 text-xs font-semibold transition ${
                  ws.speakerMode === "single"
                    ? "bg-studio-accent text-studio-accentContrast shadow-sm"
                    : "text-studio-muted hover:bg-studio-panelSoft hover:text-studio-text"
                }`}
              >
                <User size={13} />
                Single Voice
              </button>
              <button
                type="button"
                disabled={ws.isGenerating}
                onClick={() => ws.setSpeakerMode("multi")}
                className={`inline-flex items-center justify-center gap-1.5 rounded-xl px-3 py-2 text-xs font-semibold transition ${
                  ws.speakerMode === "multi"
                    ? "bg-studio-accent text-studio-accentContrast shadow-sm"
                    : "text-studio-muted hover:bg-studio-panelSoft hover:text-studio-text"
                }`}
              >
                <Users size={13} />
                Multi-Speaker
                {ws.speakerMode === "multi" && (
                  <span className="rounded-full bg-white/20 px-1.5 py-0.2 text-[10px] tabular-nums">
                    {ws.speakers.length}
                  </span>
                )}
              </button>
            </div>
          </div>

          {ws.speakerMode === "multi" ? (
            <CastPanel
              script={ws.script}
              speakers={ws.speakers}
              profiles={ws.profiles}
              unlabeledMode={ws.unlabeledMode}
              stereoPan={ws.stereoPan}
              speakerSwitchPauseMs={ws.speakerSwitchPauseMs}
              loudnessTarget={ws.loudnessTarget}
              styleIntensity={ws.styleIntensity}
              inferenceTimesteps={ws.inferenceTimesteps}
              denoiseReference={ws.denoiseReference}
              normalizeText={ws.normalizeText}
              error={ws.referenceRequirementError}
              onAddSpeaker={ws.addSpeaker}
              onUpdateSpeaker={ws.updateSpeaker}
              onRemoveSpeaker={ws.removeSpeaker}
              onUploadSpeakerAudio={(id, file) => void ws.uploadSpeakerAudio(id, file)}
              onUnlabeledModeChange={ws.setUnlabeledMode}
              onStereoPanChange={ws.setStereoPan}
              onSpeakerSwitchPauseChange={ws.setSpeakerSwitchPauseMs}
              onLoudnessTargetChange={ws.setLoudnessTarget}
              onStyleIntensityChange={ws.setStyleIntensity}
              onInferenceTimestepsChange={ws.setInferenceTimesteps}
              onDenoiseReferenceChange={ws.setDenoiseReference}
              onNormalizeTextChange={ws.setNormalizeText}
            />
          ) : (
            <VoiceSettings
            provider={ws.provider}
            voiceMode={ws.voiceMode}
            onVoiceModeChange={ws.setVoiceMode}
            voiceDescription={ws.voiceDescription}
            onVoiceDescriptionChange={ws.setVoiceDescription}
            speed={ws.speed}
            emotion={ws.emotion}
            styleIntensity={ws.styleIntensity}
            cloneMode={ws.cloneMode}
            cloneStrength={ws.cloneStrength}
            inferenceTimesteps={ws.inferenceTimesteps}
            onInferenceTimestepsChange={ws.setInferenceTimesteps}
            denoiseReference={ws.denoiseReference}
            normalizeText={ws.normalizeText}
            loudnessTarget={ws.loudnessTarget}
            onLoudnessTargetChange={ws.setLoudnessTarget}
            referenceAudio={ws.referenceAudio}
            referenceText={ws.referenceText}
            referenceQualityReport={ws.referenceQualityReport}
            profiles={ws.profiles}
            selectedProfileId={ws.selectedProfileId}
            referenceAudioError={ws.referenceRequirementError}
            onSpeedChange={ws.setSpeed}
            onEmotionChange={ws.setEmotion}
            onStyleIntensityChange={ws.setStyleIntensity}
            onCloneModeChange={ws.setCloneMode}
            onCloneStrengthChange={ws.setCloneStrength}
            onDenoiseReferenceChange={ws.setDenoiseReference}
            onNormalizeTextChange={ws.setNormalizeText}
            onReferenceAudioChange={(file) => void ws.handleReferenceAudioChange(file)}
            onReferenceTextChange={ws.setReferenceText}
            onProfileSelect={ws.selectProfile}
            onProfileSave={(name, consent) => void ws.saveProfile(name, consent)}
            onProfileDelete={() => {
              if (ws.selectedProfileId) setConfirmDeleteProfile(true);
            }}
          />
          )}
          <GenerateButton
            disabled={ws.generateDisabled || ws.capabilityDisabled}
            loading={ws.isGenerating}
            disabledReason={ws.disabledReason}
            engineLabel="Generate Local Audio"
            onClick={() => void ws.generateAudio()}
          />
          <StatusPanel
            status={ws.status}
            error={ws.error}
            completedChunks={ws.progress?.completed}
            totalChunks={ws.progress?.total}
            progressMessage={ws.progress?.message}
            onCancel={ws.status === "generating" ? () => void ws.handleCancelGeneration() : undefined}
            cancelling={ws.cancelling}
            onOpenChunks={
              ws.status === "failed" && (ws.audioResult?.jobId || ws.lastJobId) && (ws.progress?.completed ?? 0) > 0
                ? () => setChunkModalOpen(true)
                : undefined
            }
          />
          <AudioPreview
            result={ws.audioResult}
            onOpenChunks={ws.audioResult?.jobId ? () => setChunkModalOpen(true) : undefined}
          />
        </aside>
      </div>

      {chunkModalOpen && (ws.audioResult?.jobId || ws.lastJobId) && (
        <ChunkEditorModal
          job={{
            id: (ws.audioResult?.jobId || ws.lastJobId) as string,
            title: ws.title || ws.audioResult?.filename || "Current Project"
          }}
          onClose={() => setChunkModalOpen(false)}
          onMasterAudioUpdated={(jobId, version) => ws.refreshAudioPreviewVersion(jobId, version)}
          onLexiconSaved={() => void ws.refreshNormalization()}
        />
      )}

      <BurmeseLexiconModal
        open={lexiconOpen}
        onClose={() => setLexiconOpen(false)}
        onLexiconSaved={() => void ws.refreshNormalization()}
      />

      <ConfirmDialog
        open={confirmNewProject}
        title="Start a New Project?"
        description="This clears the current project name and script draft. Your selected voice profile and settings will stay ready."
        confirmLabel="New Project"
        tone="accent"
        onConfirm={() => {
          setConfirmNewProject(false);
          ws.resetWorkspace();
        }}
        onCancel={() => setConfirmNewProject(false)}
      />

      <ConfirmDialog
        open={confirmDeleteProfile}
        title="Delete Voice Profile?"
        description="This permanently removes the saved voice profile and its local reference audio file."
        detail={selectedProfile?.name}
        confirmLabel={deletingProfile ? "Deleting..." : "Delete Profile"}
        busy={deletingProfile}
        onConfirm={() => void handleConfirmDeleteProfile()}
        onCancel={() => setConfirmDeleteProfile(false)}
      />

      {/* Generation / Project Load Toast */}
      {ws.completionToast && (
        <div
          role="status"
          className="studio-card-bg fixed bottom-5 right-5 z-50 flex max-w-sm items-center gap-3 rounded-2xl border border-studio-accent/45 px-4 py-3 shadow-2xl"
        >
          <div className="grid h-8 w-8 shrink-0 place-items-center rounded-xl bg-studio-accent/15 text-studio-accent">
            <CheckCircle2 size={17} />
          </div>
          <p className="min-w-0 flex-1 truncate text-xs font-semibold text-studio-text sm:text-sm">
            {ws.completionToast}
          </p>
          <button
            type="button"
            onClick={ws.dismissToast}
            aria-label="Dismiss notification"
            className="grid h-7 w-7 shrink-0 place-items-center rounded-lg text-studio-muted transition hover:bg-studio-panelSoft hover:text-studio-text"
          >
            <X size={14} />
          </button>
        </div>
      )}
    </StudioPageShell>
  );
}
