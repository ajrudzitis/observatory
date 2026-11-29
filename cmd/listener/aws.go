package main

import (
	"context"
	"encoding/json"
	"fmt"
	"os"
	"os/exec"
	"strings"
)

type awsConfig struct{ region string }

func (a awsConfig) command(ctx context.Context, args ...string) ([]byte, error) {
	args = append([]string{"--region", a.region, "--output", "json", "--no-cli-pager", "--no-cli-auto-prompt"}, args...)
	cmd := exec.CommandContext(ctx, "aws", args...)
	data, err := cmd.Output()
	if exit, ok := err.(*exec.ExitError); ok {
		return nil, fmt.Errorf("aws %s %s: %s", args[6], args[7], strings.TrimSpace(string(exit.Stderr)))
	}
	return data, err
}

func (a awsConfig) secret(ctx context.Context, name string) ([]byte, error) {
	data, err := a.command(ctx, "ssm", "get-parameter", "--name", name, "--with-decryption", "--query", "Parameter.Value")
	if err != nil {
		return nil, err
	}
	var value string
	if err := json.Unmarshal(data, &value); err != nil {
		return nil, err
	}
	return []byte(value), nil
}

type s3Store struct {
	aws    awsConfig
	bucket string
}

func (s s3Store) get(ctx context.Context, key string) ([]byte, string, error) {
	file, err := os.CreateTemp("", "observatory-*.json")
	if err != nil {
		return nil, "", err
	}
	file.Close()
	defer os.Remove(file.Name())
	meta, err := s.aws.command(ctx, "s3api", "get-object", "--bucket", s.bucket, "--key", key, file.Name())
	if err != nil {
		if strings.Contains(err.Error(), "(NoSuchKey)") {
			return nil, "*", nil
		}
		return nil, "", err
	}
	var result struct{ ETag string }
	if err := json.Unmarshal(meta, &result); err != nil || result.ETag == "" {
		return nil, "", fmt.Errorf("missing S3 ETag for %s", key)
	}
	data, err := os.ReadFile(file.Name())
	return data, result.ETag, err
}

func (s s3Store) put(ctx context.Context, key string, data []byte, etag string) error {
	file, err := os.CreateTemp("", "observatory-*.json")
	if err != nil {
		return err
	}
	defer os.Remove(file.Name())
	_, err = file.Write(data)
	closeErr := file.Close()
	if err != nil {
		return err
	}
	if closeErr != nil {
		return closeErr
	}
	args := []string{"s3api", "put-object", "--bucket", s.bucket, "--key", key,
		"--body", file.Name(), "--content-type", "application/json", "--cache-control", "public, max-age=15"}
	switch etag {
	case "*":
		args = append(args, "--if-none-match", "*")
	case "":
	default:
		args = append(args, "--if-match", etag)
	}
	_, err = s.aws.command(ctx, args...)
	if err != nil && (strings.Contains(err.Error(), "(PreconditionFailed)") || strings.Contains(err.Error(), "(ConditionalRequestConflict)")) {
		return errConflict
	}
	return err
}
