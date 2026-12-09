import { memo, useState, useEffect, useMemo, useCallback } from 'react';
import { Github, Lock, Globe } from 'lucide-react';
import { ICON_SIZES } from '../../../shared/constants';
import { Button, Input, Select, ToggleGroup, type SelectOption, type ToggleGroupOption } from '../../../shared/ui';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogContent,
  AlertDialogHeader,
  AlertDialogFooter,
  AlertDialogTitle,
  AlertDialogDescription,
  AlertDialogCancel,
} from '../../../shared/ui/alert-dialog';
import { getFolderNameFromPath } from '../../../shared/utils/path';
import type { GitHubAuthStatus, GitHubOrganization, GitHubOrganizationsResult } from '../../../context';

const VISIBILITY_OPTIONS: ToggleGroupOption[] = [
  { value: 'private', label: 'Private', icon: <Lock size={12} /> },
  { value: 'public', label: 'Public', icon: <Globe size={12} /> },
];

interface PublishToCloudModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onPublishToGitHub?: (name: string, isPrivate: boolean, owner: string) => Promise<void>;
  onConnectGitHub?: () => void;
  onLoadOrganizations?: () => Promise<GitHubOrganizationsResult>;
  isPublishing?: boolean;
  ghAuthStatus?: GitHubAuthStatus | null;
  repoPath?: string;
}

function PublishToCloudModal({
  open,
  onOpenChange,
  onPublishToGitHub,
  onConnectGitHub,
  onLoadOrganizations,
  isPublishing = false,
  ghAuthStatus,
  repoPath,
}: PublishToCloudModalProps): JSX.Element {
  const [repoName, setRepoName] = useState('my-repo');
  const [visibility, setVisibility] = useState('private');
  const [selectedOwner, setSelectedOwner] = useState('');
  const [organizations, setOrganizations] = useState<GitHubOrganization[]>([]);
  const [isLoadingOrgs, setIsLoadingOrgs] = useState(false);
  const isAuthenticated = ghAuthStatus?.loggedIn === true;
  const username = ghAuthStatus?.username || '';

  const ownerOptions = useMemo((): SelectOption[] => {
    const options: SelectOption[] = [];
    if (username) {
      options.push({ value: username, label: `${username} (personal)` });
    }
    organizations.forEach((org) => {
      options.push({ value: org.login, label: org.name || org.login });
    });
    return options;
  }, [username, organizations]);
  const owner = selectedOwner || username;
  const ownerAvailable = ownerOptions.some((option) => option.value === owner);
  const canPublish = Boolean(isAuthenticated && ownerAvailable && repoName.trim()
    && onPublishToGitHub && !isLoadingOrgs && !isPublishing);

  useEffect(() => {
    if (!open) return;
    const defaultRepoName = repoPath ? getFolderNameFromPath(repoPath) : 'my-repo';
    setRepoName(defaultRepoName);
    setVisibility('private');
  }, [open, repoPath]);

  useEffect(() => {
    setSelectedOwner('');
  }, [open, repoPath, username]);

  useEffect(() => {
    setOrganizations([]);
    if (!open || !isAuthenticated || !onLoadOrganizations) {
      setIsLoadingOrgs(false);
      return;
    }

    let active = true;
    const loadOrgs = async () => {
      setIsLoadingOrgs(true);
      try {
        const result = await onLoadOrganizations();
        if (active && result.success && result.username.toLowerCase() === username.toLowerCase()) {
          setOrganizations(result.organizations);
        }
      } catch {
        // The signed-in account remains available when organization discovery fails.
      } finally {
        if (active) setIsLoadingOrgs(false);
      }
    };

    void loadOrgs();
    return () => { active = false; };
  }, [open, isAuthenticated, username, onLoadOrganizations]);

  const handlePublish = useCallback(async () => {
    if (!canPublish || !onPublishToGitHub) return;
    await onPublishToGitHub(repoName.trim(), visibility === 'private', owner);
    onOpenChange(false);
  }, [canPublish, onPublishToGitHub, repoName, owner, visibility, onOpenChange]);

  const handlePublishAction = useCallback((event: React.MouseEvent<HTMLButtonElement>): void => {
    event.preventDefault();
    void handlePublish();
  }, [handlePublish]);

  return (
    <AlertDialog
      open={open}
      onOpenChange={onOpenChange}
      closeOnInteractOutside={!isAuthenticated}
    >
      <AlertDialogContent size="lg">
        <AlertDialogHeader>
          <AlertDialogTitle className="flex items-center gap-2">
            <Github size={ICON_SIZES.sm} />
            Publish to Cloud
          </AlertDialogTitle>
          <AlertDialogDescription>
            Publish this local project to GitHub for backup and collaboration.
          </AlertDialogDescription>
        </AlertDialogHeader>

        <div className="px-6 pb-2 space-y-4">
          {!isAuthenticated ? (
            <div className="flex min-h-44 flex-col items-center justify-center rounded-lg border border-theme-default bg-theme-surface px-6 py-6 text-center">
              <p className="text-sm font-medium text-theme-primary">
                Connect GitHub to publish this project.
              </p>
              <p className="mt-2 max-w-sm text-xs leading-5 text-theme-muted">
                Publishing creates a remote backup and makes it easier to share this project with collaborators.
              </p>

              <Button
                size="sm"
                className="mt-4 min-w-40"
                onClick={onConnectGitHub}
                disabled={!onConnectGitHub}
              >
                <Github size={ICON_SIZES.xs} />
                Connect GitHub
              </Button>
            </div>
          ) : (
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
              {/* Repository name */}
              <div>
                <label className="block text-xs text-theme-secondary mb-1.5 font-medium">
                  Repository Name
                </label>
                <Input
                  id="publish-cloud-repo-name"
                  type="text"
                  value={repoName}
                  onChange={(e) => setRepoName(e.target.value)}
                  placeholder="my-repo"
                />
              </div>

              {/* Organization picker */}
              <div>
                <label className="block text-xs text-theme-secondary mb-1.5 font-medium">
                  Organization
                </label>
                <Select
                  value={owner}
                  onValueChange={setSelectedOwner}
                  options={ownerOptions}
                  placeholder="Choose an owner"
                  disabled={isLoadingOrgs || isPublishing}
                />
              </div>

              {/* Visibility */}
              <div className="lg:col-span-2">
                <label className="block text-xs text-theme-secondary mb-1.5 font-medium">
                  Visibility
                </label>
                <ToggleGroup
                  value={visibility}
                  onValueChange={setVisibility}
                  options={VISIBILITY_OPTIONS}
                  disabled={isPublishing}
                />
                <p className="text-theme-muted text-xs mt-1.5">
                  {visibility === 'private'
                    ? 'Only you and collaborators can view this repository'
                    : 'Anyone on the internet can view this repository'}
                </p>
              </div>
            </div>
          )}
        </div>

        {isAuthenticated && (
          <AlertDialogFooter className="items-center gap-2">
            <AlertDialogCancel disabled={isPublishing}>Cancel</AlertDialogCancel>
            <AlertDialogAction
              variant="default"
              onClick={handlePublishAction}
              loading={isPublishing}
              disabled={!canPublish}
            >
              <Github size={ICON_SIZES.xs} />
              Publish to Cloud
            </AlertDialogAction>
          </AlertDialogFooter>
        )}
      </AlertDialogContent>
    </AlertDialog>
  );
}

export default memo(PublishToCloudModal);
