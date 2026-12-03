import type { CommandClass } from "clipanion";
import type { CliContext } from "../api-command.ts";
import {
  AgentDoctorCommand,
  AgentHowToWatchCommand,
  AgentOptInUdsCommand,
  AgentOptOutUdsCommand,
} from "./agent.ts";
import { ApiPassthroughCommand } from "./api.ts";
import {
  AttachCommand,
  AttachDeleteCommand,
  AttachDownloadCommand,
  AttachListCommand,
} from "./attach.ts";
import {
  CommentAddCommand,
  CommentDeleteCommand,
  CommentEditCommand,
  CommentHideCommand,
  CommentListCommand,
  CommentUnhideCommand,
  CommentViewCommand,
  MeCommand,
} from "./comment.ts";
import { ConfigShowCommand } from "./config.ts";
import {
  IntegrationInstallAllCommand,
  IntegrationInstallCommand,
  IntegrationStatusCommand,
  IntegrationUninstallAllCommand,
  IntegrationUninstallCommand,
} from "./integration.ts";
import {
  IssueBlockCommand,
  IssueCloseCommand,
  IssueCreateCommand,
  IssueDeleteCommand,
  IssueEditCommand,
  IssueEventsCommand,
  IssueListCommand,
  IssueRefsCommand,
  IssueRestoreCommand,
  IssueStatusCommand,
  IssueTransferCommand,
  IssueUnblockCommand,
  IssueViewCommand,
  IssueWatchAddCommand,
  IssueWatchCommand,
  IssueWatchRemoveCommand,
} from "./issue.ts";
import {
  LabelCreateCommand,
  LabelDeleteCommand,
  LabelEditCommand,
  LabelListCommand,
} from "./label.ts";
import { LoginCommand } from "./login.ts";
import { LogoutCommand } from "./logout.ts";
import {
  MetadataGetCommand,
  MetadataNamespacesCommand,
  MetadataSetCommand,
  MetadataUnsetCommand,
} from "./metadata.ts";
import {
  ProjectEditCommand,
  ProjectLinkCommand,
  ProjectListCommand,
  ProjectMembersAddCommand,
  ProjectMembersCommand,
  ProjectUnlinkCommand,
} from "./project.ts";
import {
  QuestionAnswerCommand,
  QuestionListCommand,
  QuestionWaitCommand,
  QuestionWithdrawCommand,
} from "./question.ts";
import { SearchCommand } from "./search.ts";
import {
  SpecCommentsCommand,
  SpecListCommand,
  SpecPullCommand,
  SpecPushCommand,
  SpecResolveCommand,
  SpecReviewCommand,
  SpecStatusCommand,
  SpecWaitCommand,
  SpecWithdrawCommand,
} from "./spec.ts";
import {
  StatusCreateCommand,
  StatusDeleteCommand,
  StatusEditCommand,
  StatusInitCommand,
  StatusListCommand,
} from "./status.ts";
import { TokenRotateCommand } from "./token.ts";
import { UpgradeCommand } from "./upgrade.ts";
import { WatchCommand } from "./watch.ts";
import { WhoamiCommand } from "./whoami.ts";

/** Every registerable command; grows as command files land. */
export const commands: Array<CommandClass<CliContext>> = [
  LoginCommand,
  LogoutCommand,
  TokenRotateCommand,
  WhoamiCommand,
  ConfigShowCommand,
  AgentHowToWatchCommand,
  AgentDoctorCommand,
  AgentOptOutUdsCommand,
  AgentOptInUdsCommand,
  IntegrationStatusCommand,
  IntegrationInstallCommand,
  IntegrationUninstallCommand,
  IntegrationInstallAllCommand,
  IntegrationUninstallAllCommand,
  ProjectListCommand,
  ProjectMembersCommand,
  ProjectMembersAddCommand,
  ProjectEditCommand,
  ProjectLinkCommand,
  ProjectUnlinkCommand,
  IssueListCommand,
  IssueCreateCommand,
  IssueViewCommand,
  IssueEventsCommand,
  IssueRefsCommand,
  IssueWatchCommand,
  IssueWatchAddCommand,
  IssueWatchRemoveCommand,
  IssueEditCommand,
  IssueStatusCommand,
  IssueCloseCommand,
  IssueDeleteCommand,
  IssueRestoreCommand,
  IssueTransferCommand,
  IssueBlockCommand,
  IssueUnblockCommand,
  SearchCommand,
  CommentAddCommand,
  CommentListCommand,
  CommentViewCommand,
  CommentEditCommand,
  CommentDeleteCommand,
  CommentHideCommand,
  CommentUnhideCommand,
  MeCommand,
  QuestionListCommand,
  QuestionWaitCommand,
  QuestionAnswerCommand,
  QuestionWithdrawCommand,
  SpecPushCommand,
  SpecWithdrawCommand,
  SpecPullCommand,
  SpecListCommand,
  SpecStatusCommand,
  SpecWaitCommand,
  SpecCommentsCommand,
  SpecResolveCommand,
  SpecReviewCommand,
  LabelListCommand,
  LabelCreateCommand,
  LabelEditCommand,
  LabelDeleteCommand,
  MetadataGetCommand,
  MetadataNamespacesCommand,
  MetadataSetCommand,
  MetadataUnsetCommand,
  StatusListCommand,
  StatusCreateCommand,
  StatusEditCommand,
  StatusDeleteCommand,
  StatusInitCommand,
  WatchCommand,
  AttachCommand,
  AttachListCommand,
  AttachDownloadCommand,
  AttachDeleteCommand,
  ApiPassthroughCommand,
  UpgradeCommand,
];
