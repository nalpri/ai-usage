#!/usr/bin/perl
# Synthetic Claude print client and Codex app-server. No provider program is consulted.
use strict;
use warnings;
use Cwd 'getcwd';
use JSON::PP;
use IO::Handle;
use File::Path 'make_path';
use Time::HiRes 'usleep';

use File::Basename "dirname";
my $home = dirname($0);
my $codex = exists $ENV{CODEX_HOME};
open my $mode_file, '<', "$home/mode" or die;
my $mode = <$mode_file>;
close $mode_file;
STDOUT->autoflush(1);
if ($ARGV[0] eq '--version') {
    if ($mode eq 'config-race') {
        make_path("$home/repo/.codex");
        open my $file, '>', "$home/repo/.codex/config.toml" or die;
    }
    print $codex ? "codex-cli 0.163.0\n" : "2.1.306 (Claude Code)\n";
    exit;
}
if ($ARGV[0] eq '--help') {
    print "--print --output-format --verbose --session-id --setting-sources --tools --strict-mcp-config --permission-mode --allowedTools, --allowed-tools --disallowedTools --model --effort ";
    print $mode eq 'flags' ? '--safe-mode-extra' : '--safe-mode';
    exit;
}
open my $log, '>>', "$home/trace" or die;
$log->autoflush(1);
my $json = JSON::PP->new->canonical->utf8;
sub record { print $log $json->encode($_[0]), "\n" }
sub send_message { print encode_json($_[0]), "\n" }
my ($yes, $no) = (JSON::PP::true, JSON::PP::false);
open my $leader, '>', "$home/leader" or die;
print $leader $$;
close $leader;
open my $env, '-|', '/usr/bin/env' or die;
my @environment = <$env>;
chomp @environment;
close $env;
record({args => \@ARGV, directory => getcwd(), environment => \@environment});
sub stall {
    if ($mode eq 'overflow' || $mode eq 'line') {
        my $chunk = 'x' x 8192;
        $chunk .= "\n" if $mode eq 'overflow';
        while (1) { print $chunk }
    }
    if ($mode eq 'closed') { close STDOUT; sleep 20; exit }
    if ($mode eq 'dead') { exit 7 }
    if ($mode eq 'hang') { $SIG{TERM} = 'IGNORE'; sleep 20; exit }
}
sub descendant {
    return unless $mode eq 'descendant';
    my $pid = fork();
    die unless defined $pid;
    if (!$pid) {
        $SIG{TERM} = 'IGNORE';
        open my $file, '>', "$home/pid" or die;
        print $file $$;
        close $file;
        sleep 20;
        exit;
    }
    usleep(1000) until -s "$home/pid";
}
if (!$codex) {
    record({input => scalar do {local $/; <STDIN>}});
    send_message({type=>'system',subtype=>'init',session_id=>'native-session'});
    print STDERR "private response\n";
    stall();
    descendant();
    my $error = $mode eq 'error';
    print encode_json({type=>'result',is_error=>$error ? $yes : $no,subtype=>$error ? 'private response' : 'success',
        duration_ms=>19,num_turns=>2,result=>$mode eq 'long' ? 'x' x 5000 : "fixture\001 result"});
    if ($mode eq 'reported') {
        print "\n";
        open my $report, '>', "$home/reported" or die;
        close $report;
        sleep 20;
    }
    exit;
}
my $thread = 'native-thread';
my $turn = 'native-turn';
sub notify {
    my ($method, $data) = @_;
    send_message({method=>$method,params=>{threadId=>$thread,turnId=>$turn,%$data}});
}
sub finish {
    notify('turn/completed',{turn=>{id=>$turn,status=>$_[0],error=>'private response'}});
}
while (<STDIN>) {
    my $request = decode_json($_);
    record($request);
    my $method = $request->{method} // next;
    my $id = $request->{id};
    my $reply = sub {send_message({id=>$id,result=>$_[0]})};
    if ($method eq 'initialize') {
        if ($mode eq 'startup') {sleep 20; exit}
        $reply->({});
    } elsif ($method eq 'account/read') {
        $reply->({account=>{type=>$mode eq 'api' ? 'apiKey' : 'chatgpt',email=>'client@example.invalid'}});
    } elsif ($method eq 'account/rateLimits/read') {
        my $limit = {normalModelSlug=>undef,limitId=>'codex',spendControlReached=>$no,rateLimitReachedType=>undef,
            primary=>{usedPercent=>$mode eq 'exhausted'?100:4,windowDurationMins=>60,resetsAt=>4102444800},secondary=>undef,
            credits=>{hasCredits=>$mode eq 'credits'?$yes:$no,unlimited=>$no}};
        $reply->({accountId=>$mode eq 'identity'?'different':'synthetic',rateLimits=>$limit,ordinaryUsageAllowed=>$yes,rateLimitsByLimitId=>undef});
    } elsif ($method eq 'config/read') {
        my %features = map {$_=>$no} qw(apps plugins hooks multi_agent shell_tool browser_use computer_use image_generation goals memories);
        $features{hooks}=$yes if $mode eq 'hooks';
        $reply->({config=>{features=>\%features,web_search=>'disabled',project_doc_max_bytes=>0,mcp_servers=>{fixture=>{}}}});
    } elsif ($method eq 'thread/start') {
        $reply->({thread=>{id=>$thread},model=>$mode eq 'model'?'different':'fixture-model',modelProvider=>'openai',approvalPolicy=>'never',
            sandbox=>{type=>'readOnly',networkAccess=>$mode eq 'network'?$yes:$no},reasoningEffort=>'high'});
    } elsif ($method eq 'mcpServerStatus/list') {
        $reply->({data=>$mode eq 'mcp'?[{}]:[],nextCursor=>undef});
    } elsif ($method eq 'turn/start') {
        stall();
        if ($mode eq 'invalid') { $reply->({}); next }
        if ($mode eq 'refused') { send_message({id=>$id,error=>{message=>'private response'}}); next }
        if ($mode eq 'early') {usleep(70000)}
        $reply->({turn=>{id=>$turn}});
        notify('item/agentMessage/delta',{delta=>'partial'});
        if ($mode eq 'tool') {notify('item/started',{item=>{type=>'fileChange'}});next}
        if ($mode eq 'reroute') {notify('model/rerouted',{});next}
        if ($mode eq 'quota') {notify('account/rateLimits/updated',{rateLimits=>{spendControlReached=>$yes}});next}
        if ($mode eq 'fail') {finish('failed');next}
        if ($mode eq 'lost') {exit}
        next if $mode =~ /^(wait|early|unconfirmed)$/;
        descendant();
        for my $action (qw(item/permissions/requestApproval item/fileChange/requestApproval item/commandExecution/requestApproval)) {
            send_message({id=>$action,method=>$action,params=>{networkAccess=>$yes}});
            my $answer=decode_json(scalar <STDIN>);
            record($answer);
            die unless $answer->{error}->{code} == -32000;
        }
        notify('item/completed',{item=>{type=>'agentMessage',text=>'fixture result'}});
        finish('completed');
    } elsif ($method eq 'turn/interrupt') {
        $reply->({});
        finish('interrupted') unless $mode eq 'unconfirmed';
    }
}
